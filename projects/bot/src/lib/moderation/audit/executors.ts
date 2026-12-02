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
 * Deletes the executor of an entry only when the key still holds the value given, in one step: a newer entry written
 * meanwhile, by another process, stays for the change it explains.
 */
const ConsumeScript = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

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
}

function getKey(guildId: Snowflake, key: AuditKey) {
	return `wolfstar:audit:executor:${guildId}:${key.action}:${key.targetId}`;
}

/**
 * Remembers who made an audit log entry, under each of its keys, so the log of the event it explains says who did it.
 *
 * @remarks It is in Redis: with the broker on, the entry and the event may reach different processes. Without a
 * connection nothing is remembered.
 */
export async function rememberAuditExecutor(guildId: Snowflake, keys: readonly AuditKey[], executorId: Snowflake, createdAt: number): Promise<void> {
	const { redis } = container;
	if (redis?.status !== 'ready' || keys.length === 0) return;

	const pipeline = redis.pipeline();
	for (const key of keys) pipeline.set(getKey(guildId, key), `${executorId}:${createdAt}`, 'EX', AuditExecutorSeconds);
	try {
		await pipeline.exec();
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

	const { timeout = seconds(3), interval = 250, maxAge = seconds(2) } = options;
	const names = keys.map((key) => getKey(logger.guild.id, key));
	const oldest = Date.now() - maxAge;
	const deadline = Date.now() + timeout;
	while (true) {
		let values: (string | null)[];
		try {
			values = await redis.mget(...names);
		} catch (error) {
			container.logger.error(`[AuditTrail] ${logger.guild.id}: could not read the executors:`, error);
			return null;
		}

		const candidates = readRecentExecutors(values, oldest);
		const executors = new Set(candidates.map((candidate) => candidate.executorId));
		if (executors.size > 1) {
			container.logger.debug(`[AuditTrail] ${logger.guild.id}: entries of ${[...executors].join(', ')} could explain the change, nobody named`);
			return null;
		}

		if (candidates.length > 0) {
			// The entries explain this change and no other: a later change of the same thing waits for its own entry. Each
			// is deleted only while it still holds what was read, since another process may have written a newer one since,
			// and only the log that deletes one takes it: another log that read it at the same moment names nobody.
			let consumed = false;
			for (const { index } of candidates) {
				if ((await redis.eval(ConsumeScript, 1, names[index], values[index]!).catch(() => 0)) === 1) consumed = true;
			}

			// An entry that changed or went since it was read was not this change's for sure: nobody is named.
			return consumed ? candidates[0].executorId : null;
		}

		const left = deadline - Date.now();
		if (left <= 0) return null;
		await sleep(Math.min(interval, left));
	}
}

/**
 * The executors of the entries among the values read that were made at `oldest` or later, with the index of their key.
 */
function readRecentExecutors(values: readonly (string | null)[], oldest: number): { executorId: Snowflake; index: number }[] {
	const recent: { executorId: Snowflake; index: number }[] = [];
	for (const [index, value] of values.entries()) {
		if (value === null) continue;

		const [executorId, createdAt] = value.split(':');
		const time = Number(createdAt);
		if (executorId && Number.isFinite(time) && time >= oldest) recent.push({ executorId, index });
	}

	return recent;
}

/**
 * The `Changed by` line of a log, with who made the audit log entry of one of the keys, see
 * {@linkcode waitForAuditExecutor}.
 *
 * @returns The line, or `null` when who did it is not known.
 */
export async function getChangedByLine(t: Translator, logger: AuditExecutorLogger, keys: readonly AuditKey[]): Promise<string | null> {
	const executorId = await waitForAuditExecutor(logger, keys);
	return executorId === null ? null : t('events/guilds-logs:changedBy', { moderator: userMention(executorId) });
}
