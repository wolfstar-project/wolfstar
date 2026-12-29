import { parseAntiRaidResponseState } from '#lib/moderation/antiraid/response';
import type { AntiRaidResponseState } from '#lib/moderation/antiraid/response';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * How long what raid mode changed is kept past its end, in milliseconds: a raid mode whose end did not give it back (the
 * bot was down, Discord refused) can still be ended by hand with `/antiraid end` meanwhile.
 */
const Keep = 7 * 86_400_000;

/**
 * Removes the state, only when it is of the raid mode that started at `ARGV[1]` (any with `''`), and returns it.
 * Returns `{0}` when there is none, `{1}` when it is of another raid mode, and `{2, state}` when it was taken.
 */
const TakeScript = `
local value = redis.call('GET', KEYS[1])
if not value then return {0} end
if ARGV[1] ~= '' and tostring(cjson.decode(value).startedAt) ~= ARGV[1] then return {1} end
redis.call('DEL', KEYS[1])
return {2, value}
`;

/**
 * What {@linkcode takeAntiRaidResponseState} found: the state, taken; the state of another raid mode, left alone; or
 * nothing at all.
 */
export type AntiRaidStateTake =
	| { readonly kind: 'Taken'; readonly state: AntiRaidResponseState }
	| { readonly kind: 'OtherMode' }
	| { readonly kind: 'None' };

/**
 * The states of this process, for when Redis is not ready.
 */
const localStates = new Map<Snowflake, AntiRaidResponseState>();

function getKey(guildId: Snowflake) {
	return `wolfstar:antiraid:response:${guildId}`;
}

function getReadyRedis() {
	const { redis } = container;
	return redis?.status === 'ready' ? redis : null;
}

function parse(value: unknown): AntiRaidResponseState | null {
	if (typeof value !== 'string') {
		return null;
	}
	try {
		return parseAntiRaidResponseState(JSON.parse(value));
	} catch {
		return null;
	}
}

/**
 * Keeps what raid mode changed in a guild, before it changes it, so the end gives it back, a restart included.
 *
 * @remarks It is in Redis (`wolfstar:antiraid:response:<guildId>`), since the end may run on another process; without
 * Redis this process keeps it.
 *
 * @param guildId - The guild.
 * @param state - What raid mode changes.
 * @param endsAt - When raid mode ends, in milliseconds.
 * @param now - The time, in milliseconds.
 */
export async function saveAntiRaidResponseState(guildId: Snowflake, state: AntiRaidResponseState, endsAt: number, now = Date.now()) {
	const redis = getReadyRedis();
	if (redis !== null) {
		try {
			await redis.set(getKey(guildId), JSON.stringify(state), 'PX', Math.max(0, endsAt - now) + Keep);
			return;
		} catch (error) {
			container.logger.error(`[AntiRaid] Could not keep what raid mode changes in ${guildId} in Redis:`, error);
		}
	}

	localStates.set(guildId, state);
}

/**
 * Takes what raid mode changed in a guild, so it is given back once.
 *
 * @param guildId - The guild.
 * @param startedAt - When the raid mode that ends started: the state of a newer one is left alone. Without it, the
 * state of any raid mode is taken.
 */
export async function takeAntiRaidResponseState(guildId: Snowflake, startedAt?: number): Promise<AntiRaidStateTake> {
	let found: AntiRaidStateTake = { kind: 'None' };
	const redis = getReadyRedis();
	if (redis !== null) {
		try {
			found = readTake(await redis.eval(TakeScript, 1, getKey(guildId), startedAt ?? ''));
		} catch (error) {
			container.logger.error(`[AntiRaid] Could not read what raid mode changed in ${guildId} in Redis:`, error);
		}
	}
	if (found.kind !== 'None') {
		return found;
	}

	const local = localStates.get(guildId);
	if (local === undefined) {
		return found;
	}
	if (startedAt !== undefined && local.startedAt !== startedAt) {
		return { kind: 'OtherMode' };
	}
	localStates.delete(guildId);
	return { kind: 'Taken', state: local };
}

function readTake(reply: unknown): AntiRaidStateTake {
	if (!Array.isArray(reply)) {
		return { kind: 'None' };
	}
	const [status, value] = reply;
	if (status === 1) {
		return { kind: 'OtherMode' };
	}
	const state = status === 2 ? parse(value) : null;
	return state === null ? { kind: 'None' } : { kind: 'Taken', state };
}

/**
 * Forgets the states this process keeps, for the tests.
 */
export function clearLocalAntiRaidResponseStates() {
	localStates.clear();
}
