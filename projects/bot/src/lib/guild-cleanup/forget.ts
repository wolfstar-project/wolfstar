import { DerivedCacheMessages } from '#lib/database/settings/dashboard';
import { getUndoTaskId } from '#lib/moderation/common';
import { forgetHoneypotNotices } from '#lib/moderation/honeypot/channel';
import { forgetHoneypotStats } from '#lib/moderation/honeypot/stats';
import { deleteLogWebhooks, getLogWebhookChannels } from '#lib/moderation/logs/webhooks';
import { broadcastShardMessage, dispatchShardMessage, onShardMessage } from '#lib/sharder/messages';
import { lockdowns } from '#lib/structures/managers/LockdownManager';
import { removeGuildUtilities } from '#utils/functions';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import type { DeletedGuildData, ReadonlyGuildData } from 'wolfstar-database';

// A guild that comes back starts from nothing, so no process may keep the settings or the cases it had:
onShardMessage('guildDataDeleted', ({ guildId }) => {
	for (const type of ['settingsUpdate', ...DerivedCacheMessages] as const) {
		dispatchShardMessage({ type, guildId });
	}
	removeGuildUtilities(guildId);
});

/**
 * Forgets what is kept of a guild out of the database once its data was deleted: the caches of every process, the jobs
 * that undo its cases, its lockdowns, its honeypot and the webhooks of its logs with their tokens. Everything else in
 * Redis expires on its own, but the webhook of a log that was sent to a thread: it is kept by the parent of the thread,
 * which only a member of the guild can look up.
 *
 * @remarks The job of a case has the number of the case in its ID, and the numbers of a guild that comes back start
 * again from one: a job that is left would undo a new case, or keep its own job from being made.
 *
 * @param guildId - The guild.
 * @param data - What the deletion left to clean up.
 * @param settings - The settings it had before the deletion, `null` when it had none.
 */
export async function forgetGuild(guildId: Snowflake, data: DeletedGuildData, settings: ReadonlyGuildData | null): Promise<void> {
	dispatchShardMessage({ type: 'guildDataDeleted', guildId });
	broadcastShardMessage({ type: 'guildDataDeleted', guildId });

	for (const caseId of data.temporaryCaseIds) {
		await container.tasks.delete(getUndoTaskId(guildId, caseId));
	}
	await lockdowns.removeGuild(guildId);
	await forgetHoneypotNotices(guildId);
	await forgetHoneypotStats(guildId);
	// The dashboard turns `logs.webhooks` off without releasing them, so they are looked for whatever it says:
	if (settings !== null) {
		await deleteLogWebhooks([...getLogWebhookChannels({ ...settings, logsWebhooks: true })]);
	}
}
