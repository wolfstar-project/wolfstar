import { days } from 'wolfstar-shared';
import { PermissionFlagsBits } from 'discord-api-types/v10';
import { createHash } from 'node:crypto';

/**
 * How long a failure stays in the error log of a guild after it last happened, in milliseconds.
 */
export const GuildErrorRetention = days(7);

/**
 * How many different failures the error log of a guild keeps: the ones that happened last.
 */
export const MaximumGuildErrors = 50;

/**
 * What the bot was doing when it failed.
 *
 * - `Log`: sending a log to the channel of a setting (`key` is the flat key, as `logsMemberAdd`).
 * - `ModerationUndo`: undoing a temporary case when its time was up (`task` is the name of the task, as `moderationEndMute`).
 * - `AutoModerationRuleLog`: sending the log of an auto-moderation rule to the log channel of the rule (its name is the
 *   one it had when it failed, so the error log names it).
 */
export type GuildErrorSource =
	| { readonly _tag: 'Log'; readonly key: string }
	| { readonly _tag: 'ModerationUndo'; readonly task: string; readonly caseId: number }
	| { readonly _tag: 'AutoModerationRuleLog'; readonly ruleId: string; readonly ruleName: string };

/**
 * Why the bot failed, which tells an administrator how to fix it.
 *
 * - `MissingPermissions`: the bot lacks these permissions (their names in {@linkcode PermissionFlagsBits}).
 * - `ChannelDeleted`: the channel of the setting is gone, so the bot cleared the setting.
 * - `DiscordRefused`: Discord refused the request with this JSON error code.
 */
export type GuildErrorCause =
	| { readonly _tag: 'MissingPermissions'; readonly permissions: ReadonlyArray<string> }
	| { readonly _tag: 'ChannelDeleted' }
	| { readonly _tag: 'DiscordRefused'; readonly code: number };

/**
 * A failure of the bot in a guild, as the code that met it reports it.
 */
export interface GuildErrorReport {
	readonly source: GuildErrorSource;
	readonly cause: GuildErrorCause;
	/** The channel the failure happened in, when there is one. */
	readonly channelId: string | null;
}

/**
 * A failure in the error log of a guild: the same failure that happens again is one entry with a count.
 */
export interface GuildErrorEntry extends GuildErrorReport {
	/** The same for every occurrence of the same failure, see {@linkcode getGuildErrorId}. */
	readonly id: string;
	readonly count: number;
	/** When it first happened, in milliseconds. */
	readonly firstAt: number;
	/** When it last happened, in milliseconds. */
	readonly lastAt: number;
}

/**
 * The ID of a failure: the same for the same source, cause and channel, so the occurrences of one failure are counted
 * together. The case of an undo, the name of a rule and the permissions that are missing are left out: a missing
 * permission fails every case the same way, a rule that is renamed is the same rule, and giving one of two permissions
 * does not make it another failure.
 */
export function getGuildErrorId(report: GuildErrorReport): string {
	const source = getSourceKey(report.source);
	const cause = report.cause._tag === 'DiscordRefused' ? `refused:${report.cause.code}` : report.cause._tag;
	return createHash('sha256')
		.update(`${source}|${cause}|${report.channelId ?? ''}`)
		.digest('hex')
		.slice(0, 16);
}

function getSourceKey(source: GuildErrorSource): string {
	switch (source._tag) {
		case 'Log':
			return `log:${source.key}`;
		case 'ModerationUndo':
			return `undo:${source.task}`;
		case 'AutoModerationRuleLog':
			return `rule:${source.ruleId}`;
	}
}

/**
 * The permissions of `required` that `granted` lacks. An administrator lacks none.
 */
export function getMissingPermissionBits(granted: bigint, required: bigint): bigint {
	if ((granted & PermissionFlagsBits.Administrator) !== 0n) {
		return 0n;
	}
	return required & ~granted;
}

/**
 * The names of the permissions of a bit field, in the order of {@linkcode PermissionFlagsBits}.
 */
export function getPermissionNames(bits: bigint): Array<string> {
	return Object.entries(PermissionFlagsBits)
		.filter(([, bit]) => (bits & bit) !== 0n)
		.map(([name]) => name);
}

/**
 * Adds a failure to the entries of a guild: the same failure is counted on its entry, which it moves to the top, the
 * entries older than {@linkcode GuildErrorRetention} are dropped, and only the {@linkcode MaximumGuildErrors} that
 * happened last are kept.
 *
 * @param entries - The entries of the guild, latest first.
 * @returns The entries with the failure, latest first.
 */
export function addGuildError(entries: ReadonlyArray<GuildErrorEntry>, report: GuildErrorReport, now: number): Array<GuildErrorEntry> {
	const id = getGuildErrorId(report);
	const previous = entries.find((entry) => entry.id === id);
	const entry: GuildErrorEntry = {
		...report,
		id,
		count: (previous?.count ?? 0) + 1,
		firstAt: previous?.firstAt ?? now,
		lastAt: now
	};

	const others = entries.filter((other) => other.id !== id && other.lastAt > now - GuildErrorRetention);
	return [entry, ...others].slice(0, MaximumGuildErrors);
}

/**
 * Reads a stored failure, written by an older or a newer bot as well.
 *
 * @returns The failure, or `null` when what is stored is not one.
 */
export function parseGuildErrorReport(value: unknown): GuildErrorReport | null {
	if (!isRecord(value)) {
		return null;
	}

	const source = parseSource(value.source);
	const cause = parseCause(value.cause);
	const { channelId } = value;
	if (source === null || cause === null) {
		return null;
	}
	if (channelId !== null && typeof channelId !== 'string') {
		return null;
	}
	return { source, cause, channelId };
}

function parseSource(value: unknown): GuildErrorSource | null {
	if (!isRecord(value)) {
		return null;
	}
	if (value._tag === 'Log' && typeof value.key === 'string') {
		return { _tag: 'Log', key: value.key };
	}
	if (value._tag === 'ModerationUndo' && typeof value.task === 'string' && typeof value.caseId === 'number') {
		return { _tag: 'ModerationUndo', task: value.task, caseId: value.caseId };
	}
	if (value._tag === 'AutoModerationRuleLog' && typeof value.ruleId === 'string' && typeof value.ruleName === 'string') {
		return { _tag: 'AutoModerationRuleLog', ruleId: value.ruleId, ruleName: value.ruleName };
	}
	return null;
}

function parseCause(value: unknown): GuildErrorCause | null {
	if (!isRecord(value)) {
		return null;
	}
	if (value._tag === 'ChannelDeleted') {
		return { _tag: 'ChannelDeleted' };
	}
	if (value._tag === 'DiscordRefused' && typeof value.code === 'number') {
		return { _tag: 'DiscordRefused', code: value.code };
	}
	if (value._tag === 'MissingPermissions' && Array.isArray(value.permissions) && value.permissions.every((name) => typeof name === 'string')) {
		return { _tag: 'MissingPermissions', permissions: value.permissions as Array<string> };
	}
	return null;
}

/**
 * The fields a stored report, its source or its cause may have, each still to be read.
 */
interface StoredFields {
	readonly source?: unknown;
	readonly cause?: unknown;
	readonly channelId?: unknown;
	readonly _tag?: unknown;
	readonly key?: unknown;
	readonly task?: unknown;
	readonly caseId?: unknown;
	readonly ruleId?: unknown;
	readonly ruleName?: unknown;
	readonly code?: unknown;
	readonly permissions?: unknown;
}

function isRecord(value: unknown): value is StoredFields {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
