import type { Snowflake } from 'discord-api-types/v10';
import type { AntiRaidSettings, JoinGuardRule } from 'wolfstar-database';

/**
 * The name of the rule of the raid mode, which the case reason, the log of the Join Guard and its queue show.
 */
const AntiRaidRuleName = 'Raid mode';

/**
 * The rule that holds the members who join in raid mode, as the Join Guard runs it with the rules of the guild.
 *
 * @remarks It is not a row: its ID is not one of a table, so a member it stops has no rule in the queue of the
 * dashboard (`createJoinGuardCheckpoint` stores `null`) and the rule name is what stays. It has no conditions, since in
 * raid mode every member is held, and the allow list of the Join Guard still lets a member through.
 *
 * @param guildId - The guild.
 * @param settings - The settings of the Anti-Raid.
 * @param startedAt - When the raid mode started.
 */
export function createAntiRaidRule(guildId: Snowflake, settings: Pick<AntiRaidSettings, 'antiRaidKickMembers'>, startedAt: number): JoinGuardRule {
	return {
		id: 'anti-raid',
		guildId,
		name: AntiRaidRuleName,
		enabled: true,
		accountAgeMax: null,
		defaultAvatar: false,
		generatedName: false,
		nameContains: null,
		unverifiedBot: false,
		sendToCheckpoint: !settings.antiRaidKickMembers,
		roleId: null,
		directMessage: true,
		alertChannelId: null,
		hardAction: settings.antiRaidKickMembers ? 'Kick' : null,
		createdAt: startedAt
	};
}
