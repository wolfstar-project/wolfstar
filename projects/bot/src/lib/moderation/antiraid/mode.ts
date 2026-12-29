import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * What started a raid mode: the joins the Anti-Raid counted, or a moderator.
 */
export type AntiRaidTrigger = { readonly kind: 'Automatic'; readonly joins: number } | { readonly kind: 'Manual'; readonly moderatorId: Snowflake };

/**
 * The raid mode of a guild, while it lasts.
 */
export interface AntiRaidMode {
	readonly startedAt: number;
	readonly endsAt: number;
	readonly trigger: AntiRaidTrigger;
}

/**
 * How long Redis keeps a raid mode past its end, in milliseconds, so the job that ends it still finds it to say how
 * long it lasted. {@linkcode getAntiRaidMode} never returns a mode past its end.
 */
const Grace = 60_000;

/**
 * Takes the mode when there is none: `KEYS[1]` is the key, `ARGV[1]` the mode, `ARGV[2]` how long it is kept.
 * Returns what the key holds, the new mode when it was taken, and whether it was.
 */
const StartScript = `
if redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2], 'NX') then
  return {ARGV[1], 1}
end
return {redis.call('GET', KEYS[1]), 0}
`;

/**
 * Removes the mode. With `ARGV[1]` it is removed only when it is the one that started then, so the job of an old raid
 * mode never ends a newer one. Returns the mode that was removed.
 */
const EndScript = `
local value = redis.call('GET', KEYS[1])
if not value then return false end
if ARGV[1] ~= '' and tostring(cjson.decode(value).startedAt) ~= ARGV[1] then return false end
redis.call('DEL', KEYS[1])
return value
`;

/**
 * The modes of this process, for when Redis is not ready.
 */
const localModes = new Map<Snowflake, AntiRaidMode>();

function getKey(guildId: Snowflake) {
	return `wolfstar:antiraid:mode:${guildId}`;
}

/**
 * Parses what Redis holds, once, at the boundary.
 *
 * @returns The mode, `null` when it is not one.
 */
export function parseAntiRaidMode(value: string | null | false | undefined): AntiRaidMode | null {
	if (typeof value !== 'string') {
		return null;
	}

	try {
		const parsed = JSON.parse(value);
		if (typeof parsed !== 'object' || parsed === null) {
			return null;
		}
		const { startedAt, endsAt, trigger } = parsed;
		if (typeof startedAt !== 'number' || typeof endsAt !== 'number' || typeof trigger !== 'object' || trigger === null) {
			return null;
		}
		if (trigger.kind === 'Automatic' && typeof trigger.joins === 'number') {
			return { startedAt, endsAt, trigger: { kind: 'Automatic', joins: trigger.joins } };
		}
		if (trigger.kind === 'Manual' && typeof trigger.moderatorId === 'string') {
			return { startedAt, endsAt, trigger: { kind: 'Manual', moderatorId: trigger.moderatorId } };
		}
		return null;
	} catch {
		return null;
	}
}

function getReadyRedis() {
	const { redis } = container;
	return redis?.status === 'ready' ? redis : null;
}

/**
 * Reads the raid mode of a guild.
 *
 * @param guildId - The guild.
 * @param now - The time, in milliseconds.
 * @returns The mode, `null` when the guild is not in raid mode.
 */
export async function getAntiRaidMode(guildId: Snowflake, now = Date.now()): Promise<AntiRaidMode | null> {
	let mode: AntiRaidMode | null;
	const redis = getReadyRedis();
	if (redis !== null) {
		try {
			mode = parseAntiRaidMode(await redis.get(getKey(guildId)));
		} catch (error) {
			container.logger.error(`[AntiRaid] Could not read the raid mode of ${guildId} in Redis:`, error);
			mode = localModes.get(guildId) ?? null;
		}
	} else {
		mode = localModes.get(guildId) ?? null;
	}

	return mode !== null && mode.endsAt > now ? mode : null;
}

/**
 * The result of {@linkcode startAntiRaidMode}.
 */
export interface AntiRaidStart {
	readonly mode: AntiRaidMode;
	/** Whether this call started it: the process that did announces it, the others only join it. */
	readonly started: boolean;
}

/**
 * Starts the raid mode of a guild, unless it already is in raid mode.
 *
 * @remarks It is taken in one step in Redis, so the members of a raid that reach several processes start it once.
 *
 * @param guildId - The guild.
 * @param trigger - What started it.
 * @param duration - How long it lasts, in seconds.
 * @param now - The time, in milliseconds.
 */
export async function startAntiRaidMode(guildId: Snowflake, trigger: AntiRaidTrigger, duration: number, now = Date.now()): Promise<AntiRaidStart> {
	const mode: AntiRaidMode = { startedAt: now, endsAt: now + duration * 1000, trigger };
	const keep = duration * 1000 + Grace;

	const redis = getReadyRedis();
	if (redis !== null) {
		try {
			const [value, taken] = (await redis.eval(StartScript, 1, getKey(guildId), JSON.stringify(mode), keep)) as [string, number];
			if (taken === 1) {
				return { mode, started: true };
			}

			const current = parseAntiRaidMode(value);
			if (current !== null && current.endsAt > now) {
				return { mode: current, started: false };
			}

			// A mode that ended and was not removed yet (the grace), or one nothing can read, is replaced:

			await redis.set(getKey(guildId), JSON.stringify(mode), 'PX', keep);
			return { mode, started: true };
		} catch (error) {
			container.logger.error(`[AntiRaid] Could not start the raid mode of ${guildId} in Redis:`, error);
		}
	}

	const current = localModes.get(guildId);
	if (current !== undefined && current.endsAt > now) {
		return { mode: current, started: false };
	}

	localModes.set(guildId, mode);
	return { mode, started: true };
}

/**
 * Ends the raid mode of a guild.
 *
 * @param guildId - The guild.
 * @param startedAt - When the mode to end started: the job of an old raid mode passes it, so it never ends a newer one.
 * @returns The mode that ended, `null` when there was none to end.
 */
export async function endAntiRaidMode(guildId: Snowflake, startedAt?: number): Promise<AntiRaidMode | null> {
	let ended: AntiRaidMode | null = null;
	const redis = getReadyRedis();
	if (redis !== null) {
		try {
			ended = parseAntiRaidMode((await redis.eval(EndScript, 1, getKey(guildId), startedAt ?? '')) as string | false);
		} catch (error) {
			container.logger.error(`[AntiRaid] Could not end the raid mode of ${guildId} in Redis:`, error);
		}
	}

	const local = localModes.get(guildId);
	if (local !== undefined && (startedAt === undefined || local.startedAt === startedAt)) {
		localModes.delete(guildId);
		ended ??= local;
	}

	return ended;
}

/**
 * Forgets the modes this process keeps, for the tests.
 */
export function clearLocalAntiRaidModes() {
	localModes.clear();
}
