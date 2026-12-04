import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import { MaximumAntiNukeIncidentEntries, type AntiNukeCategory, type AntiNukeIncidentEntry } from 'wolfstar-database';

/**
 * The most actions one entry stands for: a prune of thousands of members crosses any threshold with this many, and a
 * set of thousands of members would only cost memory.
 */
const MaximumWeight = 100;

/**
 * Adds the actions of an entry to the set of an executor and returns whether they were new and how many are in its
 * window, in one step:
 * - the actions older than the window are dropped first;
 * - an action already in the set (an entry the gateway gave twice) is not added again (`NX`), nor listed again;
 * - what the entry was is pushed to the list the incident reads, which keeps the latest ones;
 * - both expire with the window, so an executor who stopped leaves nothing behind.
 *
 * `KEYS[1]` is the set and `KEYS[2]` the list; `ARGV[1]` is the time in milliseconds, `ARGV[2]` the window in
 * milliseconds, `ARGV[3]` the entry as JSON, `ARGV[4]` how many entries the list keeps, and the others the actions.
 */
const CountScript = `
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local added = 0
for i = 5, #ARGV do
	added = added + redis.call('ZADD', KEYS[1], 'NX', now, ARGV[i])
end
redis.call('PEXPIRE', KEYS[1], window)
if added > 0 then
	redis.call('RPUSH', KEYS[2], ARGV[3])
	redis.call('LTRIM', KEYS[2], -tonumber(ARGV[4]), -1)
end
redis.call('PEXPIRE', KEYS[2], window)
return { added, redis.call('ZCARD', KEYS[1]) }
`;

/**
 * The sets of this process, for when Redis is not ready: who acts on one process is counted there, which is all a single
 * process needs, and the most that can be done when the connection is down.
 */
const localSets = new Map<string, LocalSet>();
const localLists = new Map<string, LocalList>();

interface LocalSet {
	readonly members: Map<string, number>;
	expiresAt: number;
}

interface LocalList {
	entries: AntiNukeIncidentEntry[];
	expiresAt: number;
}

/**
 * How often the sets and the lists of this process are swept of the executors who stopped, in milliseconds, as Redis
 * expires its keys: a set is only read again when the same executor acts, so one who never does would stay.
 */
const LocalSweepInterval = 60_000;
let lastLocalSweep = 0;

function sweepLocally(now: number) {
	if (now - lastLocalSweep < LocalSweepInterval) return;
	lastLocalSweep = now;
	for (const [key, set] of localSets) {
		if (set.expiresAt <= now) localSets.delete(key);
	}
	for (const [key, list] of localLists) {
		if (list.expiresAt <= now) localLists.delete(key);
	}
}

/**
 * What counting an action found.
 */
export interface AntiNukeCount {
	/**
	 * How many actions the executor made within the window, this one included.
	 */
	readonly count: number;
	/**
	 * Whether the action was new: `false` for one the gateway gave again, which was already counted.
	 */
	readonly added: boolean;
}

function getKey(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory) {
	return `wolfstar:antinuke:actions:${guildId}:${executorId}:${category}`;
}

function getListKey(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory) {
	return `wolfstar:antinuke:entries:${guildId}:${executorId}:${category}`;
}

/**
 * The members of the set an entry adds: its ID, once for each action it stands for.
 */
function getMembers(id: string, weight: number): string[] {
	const count = Math.min(Math.max(Math.trunc(weight), 1), MaximumWeight);
	return count === 1 ? [id] : Array.from({ length: count }, (_, index) => `${id}:${index}`);
}

/**
 * Counts the actions of an executor in a category, and returns how many they made within the window, these included,
 * and whether they were new.
 *
 * @remarks The set is in Redis (`wolfstar:antinuke:actions:<guildId>:<executorId>:<category>`), since a dispatch is
 * handled by one process, not always the same one: the actions of a nuke reach several workers. An action is counted
 * once by its ID, so an entry the gateway gives again is not counted twice.
 *
 * @param guildId - The guild.
 * @param executorId - Who made the actions.
 * @param category - The category they count in.
 * @param action - The ID of the entry, or of the case, how many actions it stands for, and what it was, for the incident.
 * @param window - The window of the policy of the category, in seconds.
 * @param now - The time, in milliseconds.
 */
export async function countAntiNukeActions(
	guildId: Snowflake,
	executorId: Snowflake,
	category: AntiNukeCategory,
	action: { readonly id: string; readonly weight: number; readonly entry: AntiNukeIncidentEntry },
	window: number,
	now = Date.now()
): Promise<AntiNukeCount> {
	const key = getKey(guildId, executorId, category);
	const listKey = getListKey(guildId, executorId, category);
	const members = getMembers(action.id, action.weight);
	const windowMs = window * 1000;

	const { redis } = container;
	if (redis?.status === 'ready') {
		try {
			const entry = JSON.stringify(action.entry);
			const result = (await redis.eval(CountScript, 2, key, listKey, now, windowMs, entry, MaximumAntiNukeIncidentEntries, ...members)) as [
				number,
				number
			];
			return { count: Number(result[1]), added: Number(result[0]) > 0 };
		} catch (error) {
			container.logger.error(`[AntiNuke] Could not count the actions of ${executorId} in ${guildId} in Redis:`, error);
		}
	}

	return countLocally(key, listKey, members, action.entry, now, windowMs);
}

function countLocally(
	key: string,
	listKey: string,
	members: readonly string[],
	entry: AntiNukeIncidentEntry,
	now: number,
	windowMs: number
): AntiNukeCount {
	sweepLocally(now);

	const set = localSets.get(key) ?? { members: new Map<string, number>(), expiresAt: 0 };
	for (const [member, time] of set.members) {
		if (time <= now - windowMs) set.members.delete(member);
	}
	let added = false;
	for (const member of members) {
		if (set.members.has(member)) continue;
		set.members.set(member, now);
		added = true;
	}
	set.expiresAt = now + windowMs;
	localSets.set(key, set);

	const list = (localLists.get(listKey)?.entries ?? []).filter((listed) => listed.at > now - windowMs);
	if (added) list.push(entry);
	localLists.set(listKey, { entries: list.slice(-MaximumAntiNukeIncidentEntries), expiresAt: now + windowMs });
	return { count: set.members.size, added };
}

/**
 * Reads what the latest actions of an executor in a category were, within the window, the oldest first: the ones the
 * incident lists.
 *
 * @param guildId - The guild.
 * @param executorId - Who made the actions.
 * @param category - The category they count in.
 * @param window - The window of the policy of the category, in seconds.
 * @param now - The time, in milliseconds.
 */
export async function readAntiNukeRecentEntries(
	guildId: Snowflake,
	executorId: Snowflake,
	category: AntiNukeCategory,
	window: number,
	now = Date.now()
): Promise<AntiNukeIncidentEntry[]> {
	const listKey = getListKey(guildId, executorId, category);
	const since = now - window * 1000;

	const { redis } = container;
	if (redis?.status === 'ready') {
		try {
			const values = await redis.lrange(listKey, 0, -1);
			return values.flatMap((value) => parseEntry(value) ?? []).filter((entry) => entry.at > since);
		} catch (error) {
			container.logger.error(`[AntiNuke] Could not read the actions of ${executorId} in ${guildId} in Redis:`, error);
		}
	}

	return (localLists.get(listKey)?.entries ?? []).filter((entry) => entry.at > since);
}

function parseEntry(value: string): AntiNukeIncidentEntry | null {
	try {
		const parsed = JSON.parse(value) as Partial<AntiNukeIncidentEntry> | null;
		if (typeof parsed?.id !== 'string' || typeof parsed.action !== 'number' || typeof parsed.at !== 'number') return null;
		return {
			id: parsed.id,
			action: parsed.action,
			targetId: typeof parsed.targetId === 'string' ? parsed.targetId : null,
			targetName: typeof parsed.targetName === 'string' ? parsed.targetName : null,
			at: parsed.at
		};
	} catch {
		return null;
	}
}

/**
 * Forgets the sets this process keeps, for the tests.
 */
export function clearLocalAntiNukeCounters() {
	localSets.clear();
	localLists.clear();
	lastLocalSweep = 0;
}
