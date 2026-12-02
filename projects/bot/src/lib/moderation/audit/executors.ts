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
 * What a log needs of the logger of its guild to wait for an executor.
 */
export type AuditExecutorLogger = Pick<LoggerManager, 'guild' | 'canViewAuditLogs'>;

export interface WaitForAuditExecutorOptions {
	/** How long to wait at most, 3 seconds by default, as the nickname and role logs do. */
	timeout?: number;
	/** How often Redis is read meanwhile, every 250 milliseconds by default. */
	interval?: number;
	/**
	 * How long before the wait an entry may have been made and still explain the change, 5 seconds by default. An entry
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
	await pipeline.exec();
}

/**
 * Waits for who made the audit log entry of one of the keys, see {@linkcode rememberAuditExecutor}. The entry may come
 * before the event or after it, so the keys are read at once and then again until one is set or the time is up.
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

	const { timeout = seconds(3), interval = 250, maxAge = seconds(5) } = options;
	const names = keys.map((key) => getKey(logger.guild.id, key));
	const oldest = Date.now() - maxAge;
	const deadline = Date.now() + timeout;
	while (true) {
		const found = readNewestExecutor(await redis.mget(...names), oldest);
		if (found) return found;

		const left = deadline - Date.now();
		if (left <= 0) return null;
		await sleep(Math.min(interval, left));
	}
}

/**
 * The executor of the newest entry among the values read, of an entry made at `oldest` or later.
 */
function readNewestExecutor(values: readonly (string | null)[], oldest: number): Snowflake | null {
	let newest: { executorId: Snowflake; createdAt: number } | null = null;
	for (const value of values) {
		if (value === null) continue;

		const [executorId, createdAt] = value.split(':');
		const time = Number(createdAt);
		if (!executorId || !Number.isFinite(time) || time < oldest) continue;
		if (newest === null || time > newest.createdAt) newest = { executorId, createdAt: time };
	}

	return newest?.executorId ?? null;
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
