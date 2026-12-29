import { fetchUserReportEnabled, readSettings } from '#lib/database';
import type { ModerationAction } from '#lib/moderation/actions/base/ModerationAction';
import type { UndoTaskName } from '#lib/moderation/common';
import { getMissingPermissionBits, getPermissionNames } from '#lib/guild-errors/entries';
import type { GuildErrorCause } from '#lib/guild-errors/entries';
import { recordGuildError } from '#lib/guild-errors/store';
import { translateKey } from '#lib/structures/commands/utils';
import { getModeration } from '#utils/functions';
import type { SchemaKeys } from '#utils/moderationConstants';
import { DiscordAPIError } from '@discordjs/rest';
import type { Guild } from '@wolfstar/plugin-gateway';
import { fetchT } from '@wolfstar/plugin-i18next';
import { ScheduledTask } from '@wolfstar/plugin-scheduled-tasks';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * The base of the tasks that undo a temporary moderation action when its time is up (`moderationEnd*`, in
 * `src/scheduled-tasks/moderation`).
 *
 * @remarks
 *
 * The `moderationEntryAdd` and `moderationEntryEdit` listeners schedule one as a job that carries
 * {@linkcode ModerationData}. The outcomes of the original schedule map to the job this way:
 *
 * - ignore, when the bot is not in the guild anymore: the job ends, there is nothing to undo.
 * - delay, when the gateway is not ready yet or the guild is not available (a Discord outage): the task throws, and
 *   the job is tried again 20 seconds later (see `UndoTaskJobOptions`).
 * - finished: whatever the outcome of {@linkcode ModerationTask.handle}, the case is marked as completed.
 */
export abstract class ModerationTask<T = unknown> extends ScheduledTask<UndoTaskName> {
	public override async run(payload: ModerationData) {
		const data = payload as ModerationData<T>;
		const { gatewayClient } = this.container;

		// If the guilds are not available yet, re-schedule the task by failing the job, which is tried again later.
		if (!gatewayClient.isClientReady()) throw new Error('The gateway client is not ready yet.');

		const guild = await gatewayClient.guilds.resolve(data.guildID);
		// If the bot is not in the guild anymore, cancel the task.
		if (guild === null) {
			this.container.logger.debug(`[MODERATION] The undo of case ${data.caseID} of ${data.guildID} was cancelled, the bot left the guild`);
			return;
		}

		// If the guild is not available, re-schedule the task the same way, it is tried again 20 seconds later.
		if (!guild.available) throw new Error(`The guild ${guild.id} is not available.`);

		// Run the abstract handle function.
		try {
			await this.handle(guild, data);
		} catch (error) {
			// What Discord refuses for good (the ban is gone, the role was deleted, a permission is missing) is not
			// tried again, and the case is completed. Anything else fails the job, which is tried again later.
			if (error instanceof MissingUndoPermissionsError) {
				await this.recordFailure(guild, data, { _tag: 'MissingPermissions', permissions: getPermissionNames(error.missing) });
			}
			if (!isPermanentError(error)) throw error;
			this.container.logger.debug(`[MODERATION] The undo of case ${data.caseID} of ${guild.id} was refused:`, error);
			if (typeof error.code === 'number') await this.recordFailure(guild, data, { _tag: 'DiscordRefused', code: error.code });
		}

		// Mark the moderation entry as complete.
		try {
			await (await getModeration(guild)).complete(data.caseID);
			this.container.logger.debug(`[MODERATION] The case ${data.caseID} of ${guild.id} was completed`);
		} catch {
			// The case was deleted in the meantime.
			this.container.logger.debug(`[MODERATION] The case ${data.caseID} of ${guild.id} is gone, nothing to complete`);
		}
	}

	/**
	 * Whether the bot has guild-wide permissions, see {@linkcode ModerationTask.requirePermissions}.
	 *
	 * @param guild - The guild the case belongs to.
	 * @param permissions - The permissions to check, see {@linkcode PermissionFlagsBits}.
	 */
	protected async hasPermissions(guild: Guild, permissions: bigint) {
		return (await this.readMissingPermissions(guild, permissions)) === 0n;
	}

	/**
	 * The guild-wide permissions of `permissions` the bot lacks.
	 */
	private async readMissingPermissions(guild: Guild, permissions: bigint) {
		const me = await this.container.gatewayClient.members.fetchMe(guild.id);
		return getMissingPermissionBits((await me.permissions).bitField, permissions);
	}

	/**
	 * Records in the error log of the guild that the undo of a case failed.
	 */
	private async recordFailure(guild: Guild, data: ModerationData, cause: GuildErrorCause) {
		await recordGuildError(guild.id, { source: { _tag: 'ModerationUndo', task: this.name, caseId: data.caseID }, cause, channelId: null });
	}

	/**
	 * Fails the job when the bot lacks the permissions its undo needs, so the case is not completed for an undo that
	 * was not made: the job is tried again while it has attempts left, should the permissions come back.
	 *
	 * @param guild - The guild the case belongs to.
	 * @param permissions - The permissions the undo needs, see {@linkcode PermissionFlagsBits}.
	 */
	protected async requirePermissions(guild: Guild, permissions: bigint) {
		const missing = await this.readMissingPermissions(guild, permissions);
		if (missing === 0n) return;
		throw new MissingUndoPermissionsError(guild.id, missing);
	}

	/**
	 * The reason of the action that undoes the case, for the audit log and the moderation log.
	 *
	 * @param guild - The guild the case belongs to.
	 * @param action - What happens, e.g. `Ban released`.
	 * @param duration - The duration the case had.
	 */
	protected async getReason(guild: Guild, action: string, duration: number) {
		const t = await fetchT(guild);
		return `[MODERATION] ${action} after ${translateKey(t, 'globals:durationValue', { value: duration })}`;
	}

	/**
	 * The data of the action that undoes the case: nobody is shown as the moderator, and the user is told when both
	 * the guild and the user have the moderation direct messages on.
	 *
	 * @param guild - The guild the case belongs to.
	 * @param targetId - The user the case is about.
	 * @param context - The context of the action, e.g. the role to give back.
	 */
	protected async getActionData<ContextType = never>(
		guild: Guild,
		targetId: Snowflake,
		context?: ContextType
	): Promise<ModerationAction.Data<ContextType>> {
		const settings = await readSettings(guild);
		return {
			moderator: null,
			sendDirectMessage: settings.messagesModerationDm && (await fetchUserReportEnabled(targetId)),
			context
		};
	}

	protected abstract handle(guild: Guild, data: ModerationData<T>): unknown;
}

export interface ModerationData<T = unknown> {
	[SchemaKeys.Case]: number;
	[SchemaKeys.Guild]: string;
	[SchemaKeys.User]: string;
	[SchemaKeys.Duration]: number;
	[SchemaKeys.ExtraData]: T;
}

declare module '@wolfstar/plugin-scheduled-tasks' {
	interface ScheduledTasks extends Record<UndoTaskName, ModerationData> {}
}

/**
 * Whether an error is an answer of Discord that the same request would get again: a client error that is not a rate
 * limit. A network failure or a server error is not.
 */
function isPermanentError(error: unknown): error is DiscordAPIError {
	return error instanceof DiscordAPIError && error.status >= 400 && error.status < 500 && error.status !== 429;
}

/**
 * The bot lacks the permissions the undo of a case needs, see {@linkcode ModerationTask.requirePermissions}.
 */
class MissingUndoPermissionsError extends Error {
	public constructor(
		guildId: string,
		public readonly missing: bigint
	) {
		super(`Missing the permissions (${missing}) to undo a case of the guild ${guildId}.`);
	}
}
