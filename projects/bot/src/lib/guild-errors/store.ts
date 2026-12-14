import { addGuildError, getGuildErrorId, GuildErrorRetention, MaximumGuildErrors, parseGuildErrorReport } from '#lib/guild-errors/entries';
import type { GuildErrorEntry, GuildErrorReport } from '#lib/guild-errors/entries';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * Adds a failure to the error log of a guild, in one step: the failures older than the retention are dropped, the
 * failure is written with its count and when it first happened, and only the latest ones are kept.
 *
 * `KEYS[1]` is the hash of the failures (`<id>:r` the report, `<id>:n` the count, `<id>:f` when it first happened) and
 * `KEYS[2]` the sorted set of their IDs by when they last happened; `ARGV[1]` is the time in milliseconds, `ARGV[2]`
 * the retention in milliseconds, `ARGV[3]` how many failures are kept, `ARGV[4]` the ID and `ARGV[5]` the report.
 */
const RecordScript = `
local now = tonumber(ARGV[1])
local retention = tonumber(ARGV[2])
local maximum = tonumber(ARGV[3])
local id = ARGV[4]
local function forget(ids)
	for _, old in ipairs(ids) do
		redis.call('HDEL', KEYS[1], old .. ':r', old .. ':n', old .. ':f')
	end
end
forget(redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now - retention))
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now - retention)
redis.call('HSET', KEYS[1], id .. ':r', ARGV[5])
redis.call('HINCRBY', KEYS[1], id .. ':n', 1)
redis.call('HSETNX', KEYS[1], id .. ':f', now)
redis.call('ZADD', KEYS[2], now, id)
forget(redis.call('ZRANGE', KEYS[2], 0, -(maximum + 1)))
redis.call('ZREMRANGEBYRANK', KEYS[2], 0, -(maximum + 1))
redis.call('PEXPIRE', KEYS[1], retention)
redis.call('PEXPIRE', KEYS[2], retention)
return 1
`;

/**
 * The error logs of this process, for when Redis is not ready, latest first.
 */
const localLogs = new Map<Snowflake, Array<GuildErrorEntry>>();

function getKeys(guildId: Snowflake) {
	const key = `wolfstar:guild-errors:${guildId}`;
	return [key, `${key}:order`] as const;
}

/**
 * Records a failure of the bot in a guild, for the error log the dashboard shows.
 *
 * @remarks
 *
 * The log is in Redis (`wolfstar:guild-errors:<guildId>`), since the failures happen on every process and the API that
 * reads them runs on the gateway one. Without a connection, or when Redis fails, this process keeps it alone. It never
 * throws: the error log is best effort, and the code that failed has its own failure to handle.
 *
 * @param guildId - The guild the bot failed in.
 * @param report - What failed and why.
 */
export async function recordGuildError(guildId: Snowflake, report: GuildErrorReport, now = Date.now()): Promise<void> {
	const id = getGuildErrorId(report);
	container.logger.debug(`[GuildErrors] ${guildId}: ${report.source._tag} failed with ${report.cause._tag} (${id})`);

	const { redis } = container;
	if (redis?.status === 'ready') {
		try {
			const [hash, order] = getKeys(guildId);
			await redis.eval(RecordScript, 2, hash, order, now, GuildErrorRetention, MaximumGuildErrors, id, JSON.stringify(report));
			return;
		} catch (error) {
			container.logger.error(`[GuildErrors] Could not record a failure of ${guildId} in Redis:`, error);
		}
	}

	localLogs.set(guildId, addGuildError(localLogs.get(guildId) ?? [], report, now));
}

/**
 * Reads the error log of a guild.
 *
 * @returns The failures within the retention, the latest first.
 */
export async function fetchGuildErrors(guildId: Snowflake, now = Date.now()): Promise<Array<GuildErrorEntry>> {
	const { redis } = container;
	if (redis?.status !== 'ready') {
		return (localLogs.get(guildId) ?? []).filter((entry) => entry.lastAt > now - GuildErrorRetention);
	}

	const [hash, order] = getKeys(guildId);
	const [ids, fields] = await Promise.all([redis.zrevrangebyscore(order, '+inf', now - GuildErrorRetention, 'WITHSCORES'), redis.hgetall(hash)]);

	const entries: Array<GuildErrorEntry> = [];
	for (let i = 0; i < ids.length; i += 2) {
		const id = ids[i];
		const report = parseStoredReport(fields[`${id}:r`]);
		if (report === null) {
			continue;
		}

		const lastAt = Number(ids[i + 1]);
		entries.push({
			...report,
			id,
			count: Number(fields[`${id}:n`] ?? 1),
			firstAt: Number(fields[`${id}:f`] ?? lastAt),
			lastAt
		});
	}

	return entries;
}

/**
 * Removes failures from the error log of a guild, once an administrator fixed them.
 *
 * @param id - The failure to remove, every failure when it is not given.
 */
export async function clearGuildErrors(guildId: Snowflake, id?: string): Promise<void> {
	if (id === undefined) {
		localLogs.delete(guildId);
	} else {
		localLogs.set(
			guildId,
			(localLogs.get(guildId) ?? []).filter((entry) => entry.id !== id)
		);
	}

	const { redis } = container;
	if (redis?.status !== 'ready') {
		return;
	}

	const [hash, order] = getKeys(guildId);
	if (id === undefined) {
		await redis.del(hash, order);
		return;
	}

	await redis.multi().hdel(hash, `${id}:r`, `${id}:n`, `${id}:f`).zrem(order, id).exec();
}

function parseStoredReport(value: string | undefined): GuildErrorReport | null {
	if (value === undefined) {
		return null;
	}
	try {
		return parseGuildErrorReport(JSON.parse(value));
	} catch {
		// A value that is not JSON is not a failure this bot wrote: it is left out, as one of an unknown shape is.
		return null;
	}
}

/**
 * Forgets the error logs this process keeps, for the tests.
 */
export function clearLocalGuildErrors() {
	localLogs.clear();
}
