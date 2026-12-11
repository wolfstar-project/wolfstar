import { countAntiRaidJoin } from '#lib/moderation/antiraid/counter';
import { getAntiRaidMode, startAntiRaidMode } from '#lib/moderation/antiraid/mode';
import type { AntiRaidMode, AntiRaidTrigger } from '#lib/moderation/antiraid/mode';
import { announceAntiRaidStart, scheduleAntiRaidEnd } from '#lib/moderation/antiraid/announce';
import { readAntiRaidSettings } from '#lib/moderation/antiraid/store';
import type { GuildMember } from '@wolfstar/plugin-gateway';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import type { AntiRaidSettings } from 'wolfstar-database';

/**
 * What the Anti-Raid decides about a member who joins.
 */
export type AntiRaidJoinDecision =
	| { readonly kind: 'None' }
	| { readonly kind: 'RaidMode'; readonly mode: AntiRaidMode; readonly settings: AntiRaidSettings };

/**
 * Counts a member who joined and decides whether they join during a raid.
 *
 * @remarks Nothing is counted while the module is off, and once the guild is in raid mode the joins are not counted
 * any more: they are held, and the mode ends when its time runs out, not later for every new member.
 *
 * @param member - The member who joined.
 * @param now - When they joined, in milliseconds.
 */
export async function trackAntiRaidJoin(member: GuildMember, now = Date.now()): Promise<AntiRaidJoinDecision> {
	const { guildId } = member;
	const settings = await readAntiRaidSettings(guildId);
	if (!settings.antiRaidEnabled) {
		return { kind: 'None' };
	}

	const active = await getAntiRaidMode(guildId, now);
	if (active !== null) {
		return { kind: 'RaidMode', mode: active, settings };
	}

	const userId = (member.user ?? (await member.fetchUser())).id;
	const joins = await countAntiRaidJoin(guildId, userId, settings.antiRaidWindow, now);
	container.logger.debug(`[AntiRaid] ${userId} joined ${guildId}: ${joins} of ${settings.antiRaidThreshold} in ${settings.antiRaidWindow}s`);
	if (joins < settings.antiRaidThreshold) {
		return { kind: 'None' };
	}

	const trigger: AntiRaidTrigger = { kind: 'Automatic', joins };
	const { mode, started } = await startAntiRaidMode(guildId, trigger, settings.antiRaidDuration, now);
	if (started) {
		await beginAntiRaid(guildId, mode, settings);
	}
	return { kind: 'RaidMode', mode, settings };
}

/**
 * Does what starting a raid mode takes besides remembering it: schedules its end and tells the moderators.
 */
export async function beginAntiRaid(guildId: Snowflake, mode: AntiRaidMode, settings: AntiRaidSettings) {
	container.logger.info(`[AntiRaid] ${guildId} is in raid mode until ${new Date(mode.endsAt).toISOString()}`);
	await scheduleAntiRaidEnd(guildId, mode).catch((error: unknown) =>
		container.logger.error(`[AntiRaid] Could not schedule the end of the raid mode of ${guildId}:`, error)
	);
	await announceAntiRaidStart(guildId, mode, settings);
}
