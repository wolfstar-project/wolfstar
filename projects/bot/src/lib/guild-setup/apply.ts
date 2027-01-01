import { writeSettingsTransaction } from '#lib/database';
import { checkDashboardWrite } from '#lib/database/settings/dashboardWrite';
import { getSetupChanges, getSetupChannelFields, isEventsChannelChanged, isLogChannelChanged, type SetupDraft } from '#lib/guild-setup/draft';
import { readRuledRolePositions, type ServerSettingsManager } from '#lib/structures/commands/permissions';
import { getVerificationChannelProblem, type VerificationChannelProblem } from '#lib/verification/message';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import type { GuildData, ReadonlyGuildData } from 'wolfstar-database';

/**
 * A channel of the draft that the bot cannot post in.
 */
export interface SetupChannelProblem {
	readonly channelId: Snowflake;
	readonly problem: VerificationChannelProblem;
}

/**
 * Checks the channels the draft will write, which are the ones of the modules that are on that the setup changes, so a log is never switched
 * to a channel the bot cannot post in.
 *
 * @returns The first channel the bot cannot post in, `null` when every one is fine.
 */
export async function findSetupChannelProblem(guildId: Snowflake, draft: SetupDraft): Promise<SetupChannelProblem | null> {
	const fields = getSetupChannelFields(draft);
	const channels = [
		fields.moderation && isLogChannelChanged(draft, 'moderationChannel') ? draft.moderationChannel : null,
		fields.automod && isLogChannelChanged(draft, 'automodChannel') ? draft.automodChannel : null,
		// The event log channel of a configured server stays what it was unless the setup changes it, whatever it is:
		fields.events && isEventsChannelChanged(draft) ? draft.eventsChannel : null
	].filter((channelId): channelId is Snowflake => channelId !== null);

	for (const channelId of new Set(channels)) {
		const problem = await getVerificationChannelProblem(guildId, channelId);
		if (problem !== null) return { channelId, problem };
	}

	return null;
}

/**
 * Why a draft cannot change the administrator roles, as `checkDashboardWrite` says it.
 */
export type SetupAccessProblem = NonNullable<ReturnType<typeof checkDashboardWrite>>;

/**
 * Roles the draft chose that the server does not have any more, deleted since they were picked.
 */
export interface SetupMissingRoles {
	readonly missingRoles: readonly Snowflake[];
}

/**
 * Finds the roles the draft will write that the server no longer has: the deletion of a role is forgotten by the settings
 * when it happens, so a role deleted after it was picked would otherwise be written as a staff role nobody holds.
 */
async function findMissingRoles(guildId: Snowflake, changes: Partial<GuildData>): Promise<Snowflake[]> {
	const chosen = new Set<Snowflake>([
		...(changes.rolesAdmin ?? []),
		...(changes.rolesModerator ?? []),
		...(changes.rolesMuted ? [changes.rolesMuted] : [])
	]);
	if (chosen.size === 0) return [];

	const roles = new Set((await container.gatewayClient.roles.fetchAll(guildId)).map((role) => role.id));
	return [...chosen].filter((roleId) => !roles.has(roleId));
}

/**
 * Checks the administrator roles the draft will write with the rule of the dashboard: only the owner or an administrator
 * changes who the administrators are, and nobody locks themselves out. A member that a dashboard rule lets manage the
 * settings is no administrator by that.
 *
 * @param settings - The settings as they are now, read under the lock of the write.
 */
async function findAccessProblem(
	manager: ServerSettingsManager,
	settings: ReadonlyGuildData,
	rolesAdmin: string[]
): Promise<SetupAccessProblem | null> {
	const guild = await container.gatewayClient.guilds.fetch(manager.guildId);
	const roles = await readRuledRolePositions(manager.guildId, [manager.guildId, ...manager.roleIds], settings.permissionsRoles);
	return checkDashboardWrite({
		ownerId: guild.ownerId,
		userId: manager.userId,
		guildId: manager.guildId,
		roleIds: manager.roleIds,
		manageGuild: manager.manageGuild,
		roles,
		current: { rolesAdmin: settings.rolesAdmin, permissionsUsers: settings.permissionsUsers, permissionsRoles: settings.permissionsRoles },
		changes: { rolesAdmin }
	});
}

/**
 * Writes what the draft chose, in one transaction, as one entry of the settings activity of the administrator.
 *
 * @remarks The administrator roles are checked inside that transaction, as the dashboard checks a write, on the settings
 * as they are when it writes: an owner who demoted the administrator since cannot be undone by a draft that was checked
 * before.
 *
 * @returns Which roles of the draft are gone, or why the administrator roles were refused, `null` when everything was written.
 * Nothing is written for a refusal.
 */
export async function applySetup(manager: ServerSettingsManager, draft: SetupDraft): Promise<SetupAccessProblem | SetupMissingRoles | null> {
	using trx = await writeSettingsTransaction(manager.guildId);

	const changes = getSetupChanges(draft);
	const missingRoles = await findMissingRoles(manager.guildId, changes);
	if (missingRoles.length > 0) return { missingRoles };

	if (changes.rolesAdmin !== undefined) {
		const problem = await findAccessProblem(manager, trx.settings, changes.rolesAdmin);
		// A refusal never reaches the write, so it leaves no entry in the settings activity and tells the bot nothing changed:
		if (problem !== null) return problem;
	}

	await trx.write(changes).submitWithAudit(manager.userId);
	return null;
}
