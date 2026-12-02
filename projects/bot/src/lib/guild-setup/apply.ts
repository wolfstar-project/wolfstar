import { readSettings, writeSettings } from '#lib/database';
import { checkDashboardWrite } from '#lib/database/settings/dashboardWrite';
import { getSetupChanges, getSetupChannelFields, isEventsChannelChanged, isLogChannelChanged, type SetupDraft } from '#lib/guild-setup/draft';
import { getOnboardingChannelProblem, type OnboardingChannelProblem } from '#lib/onboarding/discord';
import { readRuledRolePositions, type ServerSettingsManager } from '#lib/structures/commands/permissions';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * A channel of the draft that the bot cannot post in.
 */
export interface SetupChannelProblem {
	readonly channelId: Snowflake;
	readonly problem: OnboardingChannelProblem;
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
		const problem = await getOnboardingChannelProblem(guildId, channelId);
		if (problem !== null) return { channelId, problem };
	}

	return null;
}

/**
 * Why a draft cannot change the administrator roles, as `checkDashboardWrite` says it.
 */
export type SetupAccessProblem = NonNullable<ReturnType<typeof checkDashboardWrite>>;

/**
 * Checks the administrator roles the draft will write with the rule of the dashboard: only the owner or an administrator
 * changes who the administrators are, and nobody locks themselves out. A member that a dashboard rule lets manage the
 * settings is no administrator by that.
 *
 * @returns Why the roles cannot be written, `null` when the draft does not change them or they can.
 */
export async function findSetupAccessProblem(manager: ServerSettingsManager, draft: SetupDraft): Promise<SetupAccessProblem | null> {
	const { rolesAdmin } = getSetupChanges(draft);
	if (rolesAdmin === undefined) return null;

	const guild = await container.gatewayClient.guilds.fetch(manager.guildId);
	const settings = await readSettings(manager.guildId);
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
 */
export function applySetup(guildId: Snowflake, administratorId: Snowflake, draft: SetupDraft): Promise<void> {
	return writeSettings(guildId, getSetupChanges(draft), administratorId);
}
