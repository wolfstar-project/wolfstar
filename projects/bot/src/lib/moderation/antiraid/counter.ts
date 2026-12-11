import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * Adds a member to the set of the joins of a guild and returns how many joined within the window, in one step: the joins
 * older than the window are dropped first, a member already in the set (one who joins again within the window) is not
 * added again, and the set expires with the window, so a guild that stopped being joined leaves nothing behind.
 *
 * `KEYS[1]` is the set; `ARGV[1]` is the time in milliseconds, `ARGV[2]` the window in milliseconds and `ARGV[3]` the member.
 */
const CountScript = `
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
redis.call('ZADD', KEYS[1], 'NX', now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return redis.call('ZCARD', KEYS[1])
`;

/**
 * The sets of this process, for when Redis is not ready: the joins that reach this process are the only ones it can count.
 */
const localSets = new Map<Snowflake, { readonly members: Map<Snowflake, number>; expiresAt: number }>();

/**
 * How often the sets of this process are swept of the guilds nobody joins anymore, in milliseconds, as Redis expires its keys.
 */
const LocalSweepInterval = 60_000;
let lastLocalSweep = 0;

function getKey(guildId: Snowflake) {
	return `wolfstar:antiraid:joins:${guildId}`;
}

/**
 * Counts a member who joined a guild, and returns how many members joined it within the window, this one included.
 *
 * @remarks The set is in Redis (`wolfstar:antiraid:joins:<guildId>`), since a dispatch is handled by one process, not
 * always the same one: the members of a raid reach several workers. A member counts once within the window.
 *
 * @param guildId - The guild.
 * @param userId - The member who joined.
 * @param window - The window of the settings, in seconds.
 * @param now - The time, in milliseconds.
 */
export async function countAntiRaidJoin(guildId: Snowflake, userId: Snowflake, window: number, now = Date.now()): Promise<number> {
	const windowMs = window * 1000;

	const { redis } = container;
	if (redis?.status === 'ready') {
		try {
			return Number(await redis.eval(CountScript, 1, getKey(guildId), now, windowMs, userId));
		} catch (error) {
			container.logger.error(`[AntiRaid] Could not count the joins of ${guildId} in Redis:`, error);
		}
	}

	return countLocally(guildId, userId, now, windowMs);
}

function countLocally(guildId: Snowflake, userId: Snowflake, now: number, windowMs: number): number {
	sweepLocally(now);

	const set = localSets.get(guildId) ?? { members: new Map<Snowflake, number>(), expiresAt: 0 };
	for (const [member, time] of set.members) {
		if (time <= now - windowMs) {
			set.members.delete(member);
		}
	}
	if (!set.members.has(userId)) {
		set.members.set(userId, now);
	}
	set.expiresAt = now + windowMs;
	localSets.set(guildId, set);
	return set.members.size;
}

function sweepLocally(now: number) {
	if (now - lastLocalSweep < LocalSweepInterval) {
		return;
	}
	lastLocalSweep = now;
	for (const [guildId, set] of localSets) {
		if (set.expiresAt <= now) {
			localSets.delete(guildId);
		}
	}
}

/**
 * Forgets the sets this process keeps, for the tests.
 */
export function clearLocalAntiRaidCounters() {
	localSets.clear();
	lastLocalSweep = 0;
}
