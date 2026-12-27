import { DerivedCacheMessages } from '#lib/database/settings/dashboard';
import { getUndoTaskId } from '#lib/moderation/common';
import { forgetHoneypotNotices, forgetLocalHoneypotNotices } from '#lib/moderation/honeypot/channel';
import { forgetHoneypotStats, forgetLocalHoneypotStats } from '#lib/moderation/honeypot/stats';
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

/**
 * Forgets what Redis keeps of a guild whose data is being deleted: its lockdowns, its honeypot and the jobs that undo its
 * cases. Everything else expires on its own, but the webhooks, see {@linkcode forgetGuildLogWebhooks}.
 *
 * @remarks
 *
 * The job of a case has the number of the case in its ID, and the numbers of a guild that comes back start again from
 * one: a job that is left would undo a new case, or keep its own job from being made.
 *
 * The jobs go last, so a failure before them leaves the cases of a guild that is kept with their undo.
 *
 * @param guildId - The guild.
 * @param data - What the deletion left to clean up.
 * @throws When something may be left. Doing it again is safe.
 */
export async function forgetGuild(guildId: Snowflake, data: DeletedGuildData): Promise<void> {
	assertRedisReady();

	await lockdowns.removeGuild(guildId);
	await forgetHoneypotNotices(guildId);
	await forgetHoneypotStats(guildId);
	for (const caseId of data.temporaryCaseIds) {
		await container.tasks.delete(getUndoTaskId(guildId, caseId));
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
