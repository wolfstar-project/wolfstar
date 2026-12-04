import type { Snowflake } from 'discord-api-types/v10';
import type { AntiNukeSettings } from 'wolfstar-database';

/**
 * The settings the trust of a user is read from.
 */
export type AntiNukeTrustSettings = Pick<AntiNukeSettings, 'antiNukeImmuneUsers' | 'antiNukeImmuneRoles'>;

/**
 * Whether a user may change the Anti-Nuke of a guild: its settings, its policies and its incidents. Only the owner and
 * the immune users may: an administrator is who the guard is against, and could otherwise turn it off a minute before.
 *
 * @param settings - The settings of the Anti-Nuke of the guild.
 * @param ownerId - The owner of the guild.
 * @param userId - The user.
 */
export function isAntiNukeTrusted(settings: AntiNukeTrustSettings, ownerId: Snowflake | null, userId: Snowflake): boolean {
	return userId === ownerId || settings.antiNukeImmuneUsers.includes(userId);
}

/**
 * Whether the actions of a user are left out of the counts: the owner, the bot itself (whose own actions name it in
 * the audit log, and which counts the moderators who ask for them instead), an immune user and who holds an immune
 * role.
 *
 * @param settings - The settings of the Anti-Nuke of the guild.
 * @param executor - Who made the actions, with the roles they hold (none when they are not a member).
 */
export function isAntiNukeImmune(
	settings: AntiNukeTrustSettings,
	executor: { readonly userId: Snowflake; readonly roleIds: readonly Snowflake[]; readonly ownerId: Snowflake | null; readonly botId: Snowflake }
): boolean {
	if (executor.userId === executor.ownerId || executor.userId === executor.botId) return true;
	if (settings.antiNukeImmuneUsers.includes(executor.userId)) return true;
	return executor.roleIds.some((roleId) => settings.antiNukeImmuneRoles.includes(roleId));
}

/**
 * The settings only the owner changes, among the ones a trusted user changes: an immune user cannot make others immune,
 * nor take somebody out of the lists.
 */
export const AntiNukeOwnerOnlyKeys = ['antiNukeImmuneUsers', 'antiNukeImmuneRoles'] as const satisfies readonly (keyof AntiNukeSettings)[];

/**
 * Whether a key of the settings is one of the Anti-Nuke, which only a trusted user writes.
 */
export function isAntiNukeSettingKey(key: string): boolean {
	return key.startsWith('antiNuke');
}

/**
 * Why a user may not write some keys of the settings: one of the Anti-Nuke when they are not trusted, an immune list
 * when they are not the owner.
 *
 * @param keys - The keys of the settings the write changes.
 * @param settings - The settings of the Anti-Nuke of the guild.
 * @param ownerId - The owner of the guild.
 * @param userId - Who writes.
 * @returns `null` when they may.
 */
export function getAntiNukeWriteDenial(
	keys: readonly string[],
	settings: AntiNukeTrustSettings,
	ownerId: Snowflake | null,
	userId: Snowflake
): 'notTrusted' | 'ownerOnly' | null {
	const own = keys.filter(isAntiNukeSettingKey);
	if (own.length === 0) return null;
	if (!isAntiNukeTrusted(settings, ownerId, userId)) return 'notTrusted';
	if (userId !== ownerId && own.some((key) => (AntiNukeOwnerOnlyKeys as readonly string[]).includes(key))) return 'ownerOnly';
	return null;
}
