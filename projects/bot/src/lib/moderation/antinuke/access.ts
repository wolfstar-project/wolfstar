import { readSettings } from '#lib/database';
import { getAntiNukeWriteDenial, isAntiNukeTrusted } from '#lib/moderation/antinuke/trust';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * The text that tells a user why they may not change some settings of the Anti-Nuke.
 */
export const AntiNukeDenialKeys = {
	notTrusted: 'commands/anti-nuke:deniedNotTrusted',
	ownerOnly: 'commands/anti-nuke:deniedOwnerOnly'
} as const;

/**
 * Why a user may not write some keys of the settings of a guild, read from the settings as the bot has them now (a
 * write of the dashboard drops them at once), see {@linkcode getAntiNukeWriteDenial}.
 *
 * @param guildId - The guild.
 * @param userId - Who writes.
 * @param keys - The keys of the settings the write changes.
 * @returns The key of the text that says why, `null` when they may.
 */
export async function readAntiNukeWriteDenial(
	guildId: Snowflake,
	userId: Snowflake,
	keys: readonly string[]
): Promise<(typeof AntiNukeDenialKeys)[keyof typeof AntiNukeDenialKeys] | null> {
	if (!keys.some((key) => key.startsWith('antiNuke'))) return null;

	const [settings, guild] = await Promise.all([readSettings(guildId), container.gatewayClient.guilds.resolve(guildId)]);
	const denial = getAntiNukeWriteDenial(keys, settings, guild?.ownerId ?? null, userId);
	return denial === null ? null : AntiNukeDenialKeys[denial];
}

/**
 * Whether a user may change the Anti-Nuke of a guild, read from the settings as the bot has them now, see
 * {@linkcode isAntiNukeTrusted}.
 *
 * @param guildId - The guild.
 * @param userId - The user.
 */
export async function readAntiNukeTrust(guildId: Snowflake, userId: Snowflake): Promise<boolean> {
	const [settings, guild] = await Promise.all([readSettings(guildId), container.gatewayClient.guilds.resolve(guildId)]);
	return isAntiNukeTrusted(settings, guild?.ownerId ?? null, userId);
}
