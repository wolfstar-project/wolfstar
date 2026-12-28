import { DerivedCacheMessages } from '#lib/database/settings/dashboard';
import { getUndoTaskId } from '#lib/moderation/common';
import { scheduleGuildUndoTasks } from '#lib/moderation/common/undoTasks';
import {
	forgetHoneypotNotices,
	forgetLocalHoneypotNotices,
	clearLocalHoneypotNotices,
	readGuildHoneypotNotices,
	restoreHoneypotNotices
} from '#lib/moderation/honeypot/channel';
import { forgetHoneypotStats, forgetLocalHoneypotStats, clearLocalHoneypotStats, restoreHoneypotStats } from '#lib/moderation/honeypot/stats';
import { deleteLogWebhooks, getLogWebhookChannels, readLogWebhook } from '#lib/moderation/logs/webhooks';
import { broadcastShardMessage, dispatchShardMessage, onShardMessage } from '#lib/sharder/messages';
import { lockdowns } from '#lib/structures/managers/LockdownManager';
import { removeGuildUtilities } from '#utils/functions';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import type { DeletedGuildData, ReadonlyGuildData } from 'wolfstar-database';

// A guild that comes back starts from nothing, so no process may keep the settings, the cases or the honeypot it had:
onShardMessage('guildDataDeleted', ({ guildId }) => {
	for (const type of ['settingsUpdate', ...DerivedCacheMessages] as const) {
		dispatchShardMessage({ type, guildId });
	}
	removeGuildUtilities(guildId);
	forgetLocalHoneypotNotices(guildId);
	forgetLocalHoneypotStats(guildId);
});

// Which guilds a worker was not told about is not known. What it remembers of the honeypots is only read while Redis cannot
// be asked, and Redis is back, so all of it goes:
onShardMessage('workerMessagesMissed', () => {
	clearLocalHoneypotNotices();
	clearLocalHoneypotStats();
});

/**
 * Forgets what Redis keeps of a guild whose data is being deleted: its lockdowns, its honeypot and the jobs that undo its
 * cases. Everything else expires on its own, but the webhooks, see {@linkcode forgetGuildLogWebhooks}.
 *
 * @remarks
 *
 * The job of a case has the number of the case in its ID, and the numbers of a guild that comes back start again from
 * one: a job that is left would undo a new case, or keep its own job from being made.
 *
 * It takes a while, so the guild is checked again once everything is gone. When that check or anything before it fails the
 * data of the guild is kept, and what was forgotten is put back.
 *
 * @param guildId - The guild.
 * @param data - What the deletion left to clean up.
 * @param assertRemoved - Throws unless the bot is still out of the guild.
 * @throws When something may be left, or what `assertRemoved` throws. Doing it again is safe.
 */
export async function forgetGuild(guildId: Snowflake, data: DeletedGuildData, assertRemoved: () => Promise<void>): Promise<void> {
	assertRedisReady();

	// Each one is added before the part it puts back is only half gone:
	const restores: Array<() => Promise<void>> = [];
	try {
		for (const lockdown of await lockdowns.fetchGuild(guildId)) {
			const releaseAt = await lockdowns.cancelRelease(lockdown);
			// One that is overdue is released at once, and `0` would keep it until it is released by hand:
			restores.push(() => lockdowns.add(lockdown, releaseAt === null ? null : Math.max(1, releaseAt - Date.now())));
			await lockdowns.remove(lockdown);
		}

		const notices = await readGuildHoneypotNotices(guildId);
		restores.push(() => restoreHoneypotNotices(notices));
		await forgetHoneypotNotices(notices);
		const catches = await forgetHoneypotStats(guildId);
		restores.push(
			() => restoreHoneypotStats(guildId, catches),
			// The transaction that deletes the cases is still open, so they are read as they were. A job that is left stays as it is:
			() => scheduleGuildUndoTasks(guildId)
		);

		for (const caseId of data.temporaryCaseIds) {
			await container.tasks.delete(getUndoTaskId(guildId, caseId));
		}

		await assertRemoved();
	} catch (error) {
		await restoreGuild(guildId, restores);
		throw error;
	}
}

/**
 * Puts back what was forgotten of a guild whose data is kept. A part that cannot be is logged, the others go on.
 */
async function restoreGuild(guildId: Snowflake, restores: ReadonlyArray<() => Promise<void>>): Promise<void> {
	for (const restore of restores) {
		await restore().catch((error: unknown) =>
			container.logger.error(`[GuildCleanup] Could not put back a part of what Redis kept of the guild ${guildId}:`, error)
		);
	}
}

/**
 * Deletes the webhooks of the logs of a guild and forgets their tokens, but the one of a log that was sent to a thread:
 * it is kept by the parent of the thread, which only a member of the guild can look up.
 *
 * @param guildId - The guild.
 * @param settings - Its settings, `null` when it has none.
 * @throws When Redis may still have a token. A webhook Discord does not delete is only logged: its token is gone.
 */
export async function forgetGuildLogWebhooks(guildId: Snowflake, settings: ReadonlyGuildData | null): Promise<void> {
	if (settings === null) {
		return;
	}
	assertRedisReady();

	// The dashboard turns `logs.webhooks` off without releasing them, so they are looked for whatever it says:
	const channelIds = [...getLogWebhookChannels({ ...settings, logsWebhooks: true })];
	// It logs what fails and goes on, so what is left is looked up:
	await deleteLogWebhooks(channelIds);
	for (const channelId of channelIds) {
		const webhook = await readLogWebhook(channelId);
		if (webhook !== null) {
			throw new Error(`The webhook of the logs of the channel ${channelId} of the guild ${guildId} is still kept.`);
		}
	}
}

/**
 * Drops what every process cached of a guild, once its data is deleted for good: before that, it would be read again.
 */
export function dropGuildCaches(guildId: Snowflake): void {
	dispatchShardMessage({ type: 'guildDataDeleted', guildId });
	broadcastShardMessage({ type: 'guildDataDeleted', guildId });
}

/**
 * Without a ready connection the helpers of the honeypot and of the webhooks only look at what this process remembers, and
 * would leave everything in Redis without an error.
 */
function assertRedisReady(): void {
	const status = container.redis?.status;
	if (status !== 'ready') {
		throw new Error(`Redis is not ready (${status}).`);
	}
}
