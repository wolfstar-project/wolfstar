import type { AuditKey } from '#lib/moderation/audit/targets';
import type { LoggerManager } from '#lib/moderation/managers/LoggerManager';
import type { Translator } from '#lib/structures/commands/utils';
import { userMention } from '@discordjs/formatters';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import { setTimeout as sleep } from 'node:timers/promises';
import { seconds } from 'wolfstar-shared';

/**
 * How long the executor of an entry is remembered, which is how long the event it explains may take to arrive.
 */
const AuditExecutorSeconds = 30;

/**
 * Remembers an entry in the hash of its key, in one step: it writes the entry, removes the entries made before the
 * cut-off that no log took, and renews the expiry of the hash, so a thing changed again and again with no log to take
 * its entries keeps a hash of the last 30 seconds and not one that grows for as long as the changes go on.
 */
const RememberScript = `
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
local entries = redis.call('HGETALL', KEYS[1])
for i = 1, #entries, 2 do
	local createdAt = tonumber(string.match(entries[i + 1], '^[^:]*:([^:]*)'))
	if createdAt and createdAt < tonumber(ARGV[3]) then redis.call('HDEL', KEYS[1], entries[i]) end
end
redis.call('EXPIRE', KEYS[1], ARGV[4])
return 1
`;

/**
 * What a log needs of the logger of its guild to wait for an executor.
 */
export type AuditExecutorLogger = Pick<LoggerManager, 'guild' | 'canViewAuditLogs'>;

export interface WaitForAuditExecutorOptions {
	/** How long to wait at most, 3 seconds by default, as the nickname and role logs do. */
	timeout?: number;
	/** How often Redis is read meanwhile, every 250 milliseconds by default. */
	interval?: number;
	/**
	 * How long before the wait an entry may have been made and still explain the change, 2 seconds by default. An entry
	 * kept for an earlier change of the same thing (moderator A renames a channel, B renames it again a moment later and
	 * the event of B comes before the entry of B) is older than that, and is not taken for this one.
	 */
	maxAge?: number;
	/**
	 * When the event the log is about came, which `maxAge` counts from; when the wait starts by default. A log that
	 * read its settings and its channel for a while still takes the entry made with its event.
	 */
	since?: number;
}

function getKey(guildId: Snowflake, key: AuditKey) {
	return `wolfstar:audit:executor:${guildId}:${key.action}:${key.targetId}`;
}

/**
 * Remembers who made an audit log entry, under each of its keys, so the log of the event it explains says who did it.
 *
 * @remarks It is in Redis: with the broker on, the entry and the event may reach different processes. Without a
 * connection nothing is remembered. Each key is a hash of the entries by their ID, so the entry of a second change of
 * the same thing never takes the place of the first one, and a log can tell when two people could have made its change.
 */
export async function rememberAuditExecutor(
	guildId: Snowflake,
	keys: readonly AuditKey[],
	executorId: Snowflake,
	createdAt: number,
	entryId: Snowflake,
	changes: Readonly<Record<string, string>> = {}
): Promise<void> {
	const { redis } = container;
	if (redis?.status !== 'ready' || keys.length === 0) return;

	// The fields the entry changed, each with the hash of its new value (`hashAuditValue`), which hold no `:` nor `,`:
	const fields = Object.entries(changes).map(([field, hash]) => `${field}=${hash}`);
	const value = `${executorId}:${createdAt}:${fields.join(',')}`;
	const cutoff = Date.now() - AuditExecutorSeconds * 1000;
	try {
		await Promise.all(keys.map((key) => redis.eval(RememberScript, 1, getKey(guildId, key), entryId, value, cutoff, AuditExecutorSeconds)));
	} catch (error) {
		container.logger.error(`[AuditTrail] ${guildId}: could not remember the executor ${executorId}:`, error);
	}
}

/**
 * Waits for who made the audit log entry of one of the keys, see {@linkcode rememberAuditExecutor}. The entry may come
 * before the event or after it, so the keys are read at once and then again until one is set or the time is up. The
 * entries that are taken are deleted, all of them (a change of a channel may make an entry of the channel and one of
 * its overwrites), so two changes of the same thing a moment apart do not both name who made the first. When the
 * entries that could explain the change name different people, nobody is named: a name that may be wrong is worse
 * than none. An error of Redis names nobody.
 *
 * @returns The ID of the executor, or `null` when none came, the bot cannot view the audit log or there is no
 * connection: then nothing is waited for.
 */
export async function waitForAuditExecutor(
	logger: AuditExecutorLogger,
	keys: readonly AuditKey[],
	options: WaitForAuditExecutorOptions = {}
): Promise<Snowflake | null> {
	const { redis } = container;
	if (redis?.status !== 'ready' || keys.length === 0) return null;
	if (!(await logger.canViewAuditLogs())) return null;

	const { timeout = seconds(3), interval = 250, maxAge = seconds(2), since = Date.now() } = options;
	const names = keys.map((key) => getKey(logger.guild.id, key));
	const oldest = since - maxAge;
	const deadline = Date.now() + timeout;
	while (true) {
		let hashes: Record<string, string>[];
		try {
			hashes = await Promise.all(names.map((name) => redis.hgetall(name)));
		} catch (error) {
			container.logger.error(`[AuditTrail] ${logger.guild.id}: could not read the executors:`, error);
			return null;
		}

		const candidates = readRecentExecutors(hashes, keys, oldest);
		const executors = new Set(candidates.map((candidate) => candidate.executorId));
		if (executors.size > 1) {
			container.logger.debug(`[AuditTrail] ${logger.guild.id}: entries of ${[...executors].join(', ')} could explain the change, nobody named`);
			return null;
		}

		// Every part of the change is waited for before any is taken (a channel renamed and given other permissions makes an
		// entry of each), so no part is left for the log of another change to take; at the deadline, what came is taken.
		if (candidates.length > 0 && (coversEveryPart(candidates, keys) || Date.now() >= deadline)) {
			// The entries explain this change and no other: a later change of the same thing waits for its own entry. They
			// are deleted by their ID, so an entry written since stays, and only the log that deletes one takes it. One entry
			// of each key, the oldest: the same person who changed the same thing twice before any log read made two
			// entries, one for the log of each change.
			let consumed = false;
			for (const { index, entryId } of getOldestOfEachKey(candidates, keys)) {
				const deleted = await redis.hdel(names[index], entryId).catch(() => null);
				// An error of Redis names nobody:
				if (deleted === null) return null;
				if (deleted === 1) consumed = true;
			}

			if (consumed) return candidates[0].executorId;

			// Another log took these entries first: read again at once, for an entry that is left, then wait for this
			// change's own as before. The entries it took are gone, so this does not loop on them.
			continue;
		}

		const left = deadline - Date.now();
		if (left <= 0) return null;
		await sleep(Math.min(interval, left));
	}
}

/**
 * The part of a change a key stands for: its group, whose keys are alternatives of one part, or the key alone.
 */
function getPart(keys: readonly AuditKey[], index: number): string {
	return keys[index].group ?? `#${index}`;
}

/**
 * Whether the candidates hold an entry of every part of the change.
 */
function coversEveryPart(candidates: readonly { index: number }[], keys: readonly AuditKey[]): boolean {
	const covered = new Set(candidates.map((candidate) => getPart(keys, candidate.index)));
	return keys.every((_, index) => covered.has(getPart(keys, index)));
}

/**
 * The executors of the entries among the hashes read that were made at `oldest` or later and changed one of the fields
 * of their key, when it names some, with the index of their key and the ID of their entry.
 */
function readRecentExecutors(hashes: readonly Record<string, string>[], keys: readonly AuditKey[], oldest: number) {
	const recent: RecentExecutor[] = [];
	for (const [index, hash] of hashes.entries()) {
		const wanted = keys[index].fields;
		for (const [entryId, value] of Object.entries(hash)) {
			const [executorId, createdAt, changed = ''] = value.split(':');
			const time = Number(createdAt);
			if (!executorId || !Number.isFinite(time) || time < oldest) continue;
			if (wanted !== undefined && !matchesFields(changed, wanted, keys[index].values)) continue;
			recent.push({ executorId, index, entryId, createdAt: time });
		}
	}

	return recent;
}

interface RecentExecutor {
	executorId: Snowflake;
	index: number;
	entryId: Snowflake;
	createdAt: number;
}

/**
 * The oldest of the candidates of each key, or of each group of keys.
 */
function getOldestOfEachKey(candidates: readonly RecentExecutor[], keys: readonly AuditKey[]): RecentExecutor[] {
	const oldest = new Map<string, RecentExecutor>();
	for (const candidate of candidates) {
		// The keys of a group are alternatives of one event, and share one entry:
		const slot = getPart(keys, candidate.index);
		const known = oldest.get(slot);
		if (known === undefined || candidate.createdAt < known.createdAt) oldest.set(slot, candidate);
	}

	return [...oldest.values()];
}

/**
 * Whether an entry that changed the fields given (comma-separated, each with the hash of its new value, as kept)
 * explains a change of the wanted ones: it changed one of them, and none to another value than the log sees. An entry
 * that kept no fields is taken: nothing says it is of another change.
 */
function matchesFields(changed: string, wanted: readonly string[], values?: Readonly<Record<string, string>>): boolean {
	if (changed === '') return true;
	const fields = new Map(
		changed.split(',').map((pair) => {
			const [field, hash] = pair.split('=');
			return [field, hash] as const;
		})
	);
	if (!wanted.some((field) => fields.has(field))) return false;

	// A field the entry changed to another value than the one the log sees was another change of it:
	return wanted.every((field) => {
		const hash = fields.get(field);
		const expected = values?.[field];
		return hash === undefined || expected === undefined || hash === expected;
	});
}

/**
 * The `Changed by` line of a log, with who made the audit log entry of one of the keys, see
 * {@linkcode waitForAuditExecutor}.
 *
 * @returns The line, or `null` when who did it is not known.
 */
export async function getChangedByLine(
	t: Translator,
	logger: AuditExecutorLogger,
	keys: readonly AuditKey[],
	options: WaitForAuditExecutorOptions = {}
): Promise<string | null> {
	const executorId = await waitForAuditExecutor(logger, keys, options);
	return executorId === null ? null : t('events/guilds-logs:changedBy', { moderator: userMention(executorId) });
}
