import { rememberAuditExecutor } from '#lib/moderation/audit/executors';
import { hashAuditValue } from '#lib/moderation/audit/fields';
import { getAuditKeys } from '#lib/moderation/audit/targets';
import type { LoggerManager } from '#lib/moderation/managers/LoggerManager';
import type { LoggerTypeContext } from '#lib/moderation/managers/loggers/base/LoggerTypeManager';
import { isNullishOrEmpty } from '@sapphire/utilities';
import { container } from '@wolfstar/http-framework';
import type { GuildAuditLogsEntry } from '@wolfstar/plugin-gateway';
import { AuditLogEvent, type Snowflake } from 'discord-api-types/v10';

/**
 * What the audit log trail needs of the logger of a guild.
 */
export type AuditEntryLogger = Pick<LoggerManager, 'guild' | 'ban' | 'unban' | 'kick' | 'nickname' | 'timeout' | 'roleUpdate' | 'prune'>;

/**
 * Hands an audit log entry to whoever needs to know who did what: the logger manager of its kind, which a listener of a
 * moderation event waits on, and the executor kept in Redis for the logs that say `Changed by`.
 *
 * @remarks An entry with no executor says nobody did it, and is left out. An entry with no target (a prune of the
 * members) is not: each part asks for the target it needs.
 */
export async function recordAuditEntry(logger: AuditEntryLogger, entry: GuildAuditLogsEntry): Promise<void> {
	const { executorId } = entry;
	if (executorId === null) return;

	if (entry.targetId !== null) handToLoggerManager(logger, entry, entry.targetId, { userId: executorId, reason: entry.reason });

	const keys = getAuditKeys(entry);
	if (keys.length === 0) return;

	container.logger.debug(
		`[AuditTrail] ${logger.guild.id}: entry ${entry.id} action ${entry.action} by ${executorId} for ${keys.map((key) => key.targetId).join(', ')}`
	);
	// The time of the entry is when the bot learned of it, by the clock of the process, as the time of the event a log
	// compares it with is: the time its ID says is by the clock of Discord, which a host clock that drifted, or a worker
	// that replays the stream late, would make look too old.
	await rememberAuditExecutor(
		logger.guild.id,
		keys,
		executorId,
		Date.now(),
		entry.id,
		Object.fromEntries(entry.changes.map((change) => [change.key, hashAuditValue(change.new)]))
	);
}

function handToLoggerManager(logger: AuditEntryLogger, entry: GuildAuditLogsEntry, targetId: Snowflake, context: LoggerTypeContext) {
	switch (entry.action) {
		case AuditLogEvent.MemberUpdate:
			return handleMemberUpdate(logger, entry, targetId, context);
		case AuditLogEvent.MemberBanAdd:
			return logger.ban.setFromAuditLogs(targetId, context);
		case AuditLogEvent.MemberBanRemove:
			return logger.unban.setFromAuditLogs(targetId, context);
		case AuditLogEvent.MemberKick:
			return logger.kick.setFromAuditLogs(targetId, context);
		case AuditLogEvent.RoleUpdate:
			return logger.roleUpdate.setFromAuditLogs(targetId, context);
		case AuditLogEvent.MessageBulkDelete:
			return logger.prune.setFromAuditLogs(targetId, { userId: context.userId });
		default:
			return undefined;
	}
}

function handleMemberUpdate(logger: AuditEntryLogger, entry: GuildAuditLogsEntry, targetId: Snowflake, context: LoggerTypeContext) {
	if (isNullishOrEmpty(entry.changes)) return;

	if (entry.changes.some((change) => change.key === 'communication_disabled_until')) {
		logger.timeout.setFromAuditLogs(targetId, context);
	}

	if (entry.changes.some((change) => change.key === 'nick')) {
		logger.nickname.setFromAuditLogs(targetId, context);
	}
}
