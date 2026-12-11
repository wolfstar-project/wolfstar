import { ModerationActions } from '#lib/moderation/actions';
import type { AntiNukeExecutor } from '#lib/moderation/antinuke/plan';
import { markOwnRoleChange } from '#lib/moderation/common/roleChanges';
import { getModeration } from '#utils/functions';
import { container } from '@wolfstar/http-framework';
import type { Guild, GuildMember } from '@wolfstar/plugin-gateway';
import { PermissionFlagsBits, type Snowflake } from 'discord-api-types/v10';
import type { AntiNukePunishment } from 'wolfstar-database';

/**
 * The permission the bot needs for each punishment.
 */
export const AntiNukePunishmentPermissions: Readonly<Record<AntiNukePunishment, bigint>> = {
	StripRoles: PermissionFlagsBits.ManageRoles,
	Timeout: PermissionFlagsBits.ModerateMembers,
	Kick: PermissionFlagsBits.KickMembers,
	Ban: PermissionFlagsBits.BanMembers
};

/**
 * Who crossed a threshold, as the bot found them: the planner's view, and the member to act on.
 */
export interface AntiNukeTarget extends AntiNukeExecutor {
	readonly member: GuildMember | null;
}

/**
 * Reads who crossed a threshold and what the bot can do to them, before anything is done.
 *
 * @param guild - The guild.
 * @param executorId - Who crossed the threshold.
 */
export async function readAntiNukeTarget(guild: Guild, executorId: Snowflake): Promise<AntiNukeTarget> {
	const { gatewayClient } = container;
	const me = await gatewayClient.members.fetchMe(guild.id);
	const ownPermissions = await me.fetchPermissions();
	const missingPermissions = (Object.entries(AntiNukePunishmentPermissions) as [AntiNukePunishment, bigint][])
		.filter(([, permission]) => !ownPermissions.has(permission))
		.map(([punishment]) => punishment);

	const member = await gatewayClient.members.fetch(guild.id, executorId).catch(() => null);
	if (member === null) {
		const user = await gatewayClient.users.fetch(executorId).catch(() => null);
		return { member: null, bot: user?.bot ?? false, problem: 'gone', missingPermissions };
	}

	const bot = member.user?.bot ?? false;
	if (guild.ownerId === executorId) return { member, bot, problem: 'owner', missingPermissions };

	// Discord refuses to act on a member whose highest role is not below the one of the bot:
	await Promise.all([me.roles.fetch(), member.roles.fetch()]);
	const [ownHighest, memberHighest] = await Promise.all([me.roles.highest, member.roles.highest]);
	if (ownHighest === null || (memberHighest !== null && ownHighest.comparePositionTo(memberHighest) <= 0)) {
		return { member, bot, problem: 'above', missingPermissions };
	}

	// Discord does not time out an administrator:
	const administrator = (await member.fetchPermissions()).has(PermissionFlagsBits.Administrator);
	return {
		member,
		bot,
		problem: null,
		missingPermissions: administrator && !missingPermissions.includes('Timeout') ? [...missingPermissions, 'Timeout'] : missingPermissions
	};
}

/**
 * What a punishment did: the roles it took, the case it made.
 */
export interface AntiNukePunishmentResult {
	readonly takenRoles: readonly Snowflake[];
	readonly caseId: number | null;
}

/**
 * Takes a punishment on who crossed a threshold. It throws when Discord refuses, which the incident says.
 *
 * @param guild - The guild.
 * @param target - Who crossed the threshold, as {@linkcode readAntiNukeTarget} read them.
 * @param executorId - Their ID.
 * @param punishment - The punishment.
 * @param reason - The reason of the case, or of the edit of the roles.
 * @param duration - How long a timeout lasts, in seconds.
 */
export async function takeAntiNukePunishment(
	guild: Guild,
	target: AntiNukeTarget,
	executorId: Snowflake,
	punishment: AntiNukePunishment,
	reason: string,
	duration: number | null
): Promise<AntiNukePunishmentResult> {
	if (punishment === 'StripRoles') {
		return { takenRoles: target.member === null ? [] : await stripRoles(guild, target.member, executorId, reason), caseId: null };
	}

	// The lock holds the logs of the guild back until the case is made, so the action is not tracked as a second one:
	const unlock = (await getModeration(guild)).createLock();
	try {
		const user = executorId;
		const entry =
			punishment === 'Ban'
				? await ModerationActions.ban.apply(guild, { user, reason }, { sendDirectMessage: false, context: 0 })
				: punishment === 'Kick'
					? await ModerationActions.kick.apply(guild, { user, reason }, { sendDirectMessage: false })
					: await ModerationActions.timeout.apply(
							guild,
							{ user, reason, duration: (duration ?? 3600) * 1000 },
							{ sendDirectMessage: false }
						);
		return { takenRoles: [], caseId: entry.id };
	} finally {
		unlock();
	}
}

/**
 * The roles of a member the bot can take: not `@everyone`, not managed by an integration, and below the highest role of
 * the bot.
 */
async function getTakeableRoles(guild: Guild, member: GuildMember): Promise<{ take: Snowflake[]; keep: Snowflake[] }> {
	const me = await container.gatewayClient.members.fetchMe(guild.id);
	const ownHighest = await me.roles.fetchHighest();
	const take: Snowflake[] = [];
	const keep: Snowflake[] = [];
	for (const roleId of member.roles.ids) {
		if (roleId === guild.id) continue;

		const role = await container.gatewayClient.roles.fetch(guild.id, roleId).catch(() => null);
		if (role === null) continue;
		if (role.managed || ownHighest === null || ownHighest.comparePositionTo(role) <= 0) keep.push(roleId);
		else take.push(roleId);
	}
	return { take, keep };
}

/**
 * Takes every role the bot can take from a member, in one edit. Each role is marked first, so the listeners of the
 * roles of a member (the undo of a mute taken by hand) know the bot took it.
 *
 * @returns The roles that were taken.
 */
async function stripRoles(guild: Guild, member: GuildMember, userId: Snowflake, reason: string): Promise<Snowflake[]> {
	const { take, keep } = await getTakeableRoles(guild, member);
	if (take.length === 0) return [];

	await Promise.all(take.map((roleId) => markOwnRoleChange(guild.id, userId, roleId)));
	await container.gatewayClient.api.guilds.editMember(guild.id, userId, { roles: keep }, { reason });
	return take;
}

/**
 * What giving the roles of an incident back did.
 */
export interface AntiNukeRolesBack {
	/**
	 * The roles given back.
	 */
	readonly given: readonly Snowflake[];
	/**
	 * The roles that still exist but are not below the highest role of the bot, which it cannot give until it is moved
	 * above them.
	 */
	readonly blocked: readonly Snowflake[];
}

/**
 * Gives a member back the roles an incident took, the ones that still exist and the bot can give; the roles they got
 * meanwhile are kept. A role that was deleted, or is managed by an integration, cannot be given back and is left out.
 *
 * @param guild - The guild.
 * @param userId - The member.
 * @param roleIds - The roles the incident took.
 * @param reason - The reason of the edit.
 * @returns The roles given back and the ones above the bot, `null` when the user is no longer a member.
 */
export async function giveAntiNukeRolesBack(
	guild: Guild,
	userId: Snowflake,
	roleIds: readonly Snowflake[],
	reason: string
): Promise<AntiNukeRolesBack | null> {
	const { gatewayClient } = container;
	const member = await gatewayClient.members.fetch(guild.id, userId).catch(() => null);
	if (member === null) return null;

	const me = await gatewayClient.members.fetchMe(guild.id);
	const ownHighest = await me.roles.fetchHighest();
	const current = new Set(member.roles.ids);
	const given: Snowflake[] = [];
	const blocked: Snowflake[] = [];
	for (const roleId of roleIds) {
		if (current.has(roleId)) continue;

		const role = await gatewayClient.roles.fetch(guild.id, roleId).catch(() => null);
		if (role === null || role.managed) continue;
		if (ownHighest === null || ownHighest.comparePositionTo(role) <= 0) blocked.push(roleId);
		else given.push(roleId);
	}
	if (given.length === 0) return { given, blocked };

	await Promise.all(given.map((roleId) => markOwnRoleChange(guild.id, userId, roleId, 'add')));
	await gatewayClient.api.guilds.editMember(guild.id, userId, { roles: [...current, ...given] }, { reason });
	return { given, blocked };
}
