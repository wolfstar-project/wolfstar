import type { Translator } from '#lib/structures/commands/utils';
import { userMention } from '@discordjs/formatters';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import { setTimeout as sleep } from 'node:timers/promises';
import { seconds } from 'wolfstar-shared';

/**
 * How long a deletion the bot is about to make is remembered, which is how long Discord may take to tell it.
 */
const OwnDeleteSeconds = 30;

/**
 * Why the bot deleted a message of a member: the feature that did, and for a report, `/prune` or a review of an automod log the moderator who asked.
 */
export type OwnDeleteSource =
	| { kind: 'automod'; ruleId: string }
	| { kind: 'honeypot' }
	| { kind: 'autodelete' }
	| { kind: 'autopurge' }
	| { kind: 'report'; moderatorId: Snowflake }
	| { kind: 'automodReview'; moderatorId: Snowflake }
	| { kind: 'prune'; moderatorId: Snowflake };

const DeleteSourceKeys = {
	automod: 'events/messages:deleteSourceAutomod',
	honeypot: 'events/messages:deleteSourceHoneypot',
	autodelete: 'events/messages:deleteSourceAutoDelete',
	autopurge: 'events/messages:deleteSourceAutoPurge',
	report: 'events/messages:deleteSourceReport',
	automodReview: 'events/messages:deleteSourceAutomodReview',
	prune: 'events/messages:deleteSourcePrune'
} as const satisfies Record<OwnDeleteSource['kind'], string>;

/**
 * Deletes a mark only when it is still the one given, in one step: the mark of another deletion stays.
 */
const ForgetScript = `
local forgotten = 0
for i = 1, #KEYS do
	if redis.call('GET', KEYS[i]) == ARGV[1] then forgotten = forgotten + redis.call('DEL', KEYS[i]) end
end
return forgotten
`;

/**
 * What a mark starts with while its deletion is pending, see {@linkcode confirmOwnMessageDelete}.
 */
const PendingPrefix = 'pending:';

function getKey(channelId: Snowflake, messageId: Snowflake) {
	return `wolfstar:logs:own-delete:${channelId}:${messageId}`;
}

/**
 * Writes a source as it is kept in Redis: `automod:<ruleId>`, `report:<moderatorId>`, `automodReview:<moderatorId>`, or the kind alone.
 */
export function encodeOwnDeleteSource(source: OwnDeleteSource): string {
	switch (source.kind) {
		case 'automod':
			return `automod:${source.ruleId}`;
		case 'report':
		case 'automodReview':
		case 'prune':
			return `${source.kind}:${source.moderatorId}`;
		default:
			return source.kind;
	}
}

/**
 * Reads a source back, see {@linkcode encodeOwnDeleteSource}.
 *
 * @returns The source, or `null` for a value that is not one.
 */
export function decodeOwnDeleteSource(value: string): OwnDeleteSource | null {
	const [kind, argument = ''] = value.split(':', 2);
	switch (kind) {
		case 'automod':
			return argument ? { kind, ruleId: argument } : null;
		case 'report':
		case 'automodReview':
		case 'prune':
			return argument ? { kind, moderatorId: argument } : null;
		case 'honeypot':
		case 'autodelete':
		case 'autopurge':
			return value === kind ? { kind } : null;
		default:
			return null;
	}
}

/**
 * Remembers that the bot is about to delete a message of a member, and why, so the log of the deleted message says so.
 *
 * @remarks It is in Redis: the deletion and its event may be handled by different processes. Without a connection
 * nothing is remembered, and an error of Redis is only logged: the mark only feeds a line of a log, and must never
 * keep the bot from deleting what it has to. A mark that is already there, of another deletion of the bot that may
 * have been made, is never written over.
 *
 * @returns The mark this call wrote, which is the only one the deletion may forget, or `null` when it wrote none.
 */
export async function markOwnMessageDelete(channelId: Snowflake, messageId: Snowflake, source: OwnDeleteSource): Promise<string | null> {
	const { redis } = container;
	if (redis?.status !== 'ready') return null;

	// Pending until Discord deleted it, see `confirmOwnMessageDelete`:
	const value = `${PendingPrefix}${encodeOwnDeleteSource(source)}`;
	try {
		return (await redis.set(getKey(channelId, messageId), value, 'EX', OwnDeleteSeconds, 'NX')) === null ? null : value;
	} catch (error) {
		container.logger.error(`[Logs] Could not mark the deletion of ${messageId} in ${channelId}:`, error);
		return null;
	}
}

/**
 * Confirms a mark once Discord deleted the message, see {@linkcode markOwnMessageDelete}: until then the deletion may
 * still fail (the author deleted the message first), and the log of the deleted message does not name the bot for it.
 *
 * @param pending - The mark `markOwnMessageDelete` wrote.
 */
export async function confirmOwnMessageDelete(channelId: Snowflake, messageId: Snowflake, pending: string): Promise<void> {
	const { redis } = container;
	if (redis?.status !== 'ready' || !pending.startsWith(PendingPrefix)) return;

	try {
		// The mark is there only while it is this deletion's, since none is written over another:
		await redis.set(getKey(channelId, messageId), pending.slice(PendingPrefix.length), 'EX', OwnDeleteSeconds, 'XX');
	} catch (error) {
		container.logger.error(`[Logs] Could not confirm the deletion of ${messageId} in ${channelId}:`, error);
	}
}

export interface TakeOwnMessageDeleteOptions {
	/** How long a pending deletion is waited for, 3 seconds by default. */
	timeout?: number;
	/** How often its mark is read meanwhile, every 250 milliseconds by default. */
	interval?: number;
}

/**
 * Why the bot deleted a message, see {@linkcode markOwnMessageDelete}. A deletion still pending is waited for: it is
 * named once Discord confirmed it, and not when it failed (the mark goes) or is still pending at the end. It answers
 * once: the mark is taken.
 */
export async function takeOwnMessageDelete(
	channelId: Snowflake,
	messageId: Snowflake,
	options: TakeOwnMessageDeleteOptions = {}
): Promise<OwnDeleteSource | null> {
	const { redis } = container;
	if (redis?.status !== 'ready') return null;

	const { timeout = seconds(3), interval = 250 } = options;
	const key = getKey(channelId, messageId);
	const deadline = Date.now() + timeout;
	try {
		while (true) {
			const value = await redis.get(key);
			if (value === null) return null;
			if (!value.startsWith(PendingPrefix)) {
				const taken = await redis.getdel(key);
				return taken === null || taken.startsWith(PendingPrefix) ? null : decodeOwnDeleteSource(taken);
			}

			const left = deadline - Date.now();
			if (left <= 0) return null;
			await sleep(Math.min(interval, left));
		}
	} catch (error) {
		container.logger.error(`[Logs] Could not read the mark of the deletion of ${messageId} in ${channelId}:`, error);
		return null;
	}
}

/**
 * Forgets a deletion the bot did not make after all, see {@linkcode markOwnMessageDelete}: only the mark it wrote,
 * `value`, so the mark of another deletion of the same message stays for the log of that one.
 */
export async function forgetOwnMessageDelete(channelId: Snowflake, messageId: Snowflake, value: string): Promise<void> {
	const { redis } = container;
	if (redis?.status !== 'ready') return;

	try {
		await redis.eval(ForgetScript, 1, getKey(channelId, messageId), value);
	} catch (error) {
		container.logger.error(`[Logs] Could not forget the mark of the deletion of ${messageId} in ${channelId}:`, error);
	}
}

/**
 * Deletes a message of a member, remembering why first, so the log of the deleted message says who deleted it. This is
 * how the bot deletes what a member wrote: a deletion that skips it is logged as if nobody knew who made it.
 *
 * @remarks When Discord refuses, or the message was already gone (its author or a moderator deleted it a moment
 * before), the mark this deletion wrote is forgotten, since the bot did not delete it. A mark of another deletion of
 * the bot, written first, is never touched. The error is thrown again, for the caller to ignore the codes it ignores.
 *
 * @returns `true`, once the message is deleted.
 */
export async function deleteMarkedMessage(channelId: Snowflake, messageId: Snowflake, source: OwnDeleteSource, reason?: string): Promise<true> {
	const mark = await markOwnMessageDelete(channelId, messageId, source);
	try {
		await container.gatewayClient.messages.delete(channelId, messageId, reason);
	} catch (error) {
		if (mark !== null) await forgetOwnMessageDelete(channelId, messageId, mark);
		throw error;
	}

	if (mark !== null) await confirmOwnMessageDelete(channelId, messageId, mark);
	return true;
}

/**
 * The marks the auto-moderation wrote for the messages it is about to delete, which `deleteMessage` forgets when its
 * deletion fails: the listeners of the rules delete through their `onDelete`, which knows nothing of the mark.
 */
const attachedMarks = new WeakMap<object, string>();

/**
 * Hands the mark the caller wrote for a message (see {@linkcode markOwnMessageDelete}) to the deletion of that message
 * object, see {@linkcode detachOwnDeleteMark}.
 */
export function attachOwnDeleteMark(message: object, value: string): void {
	attachedMarks.set(message, value);
}

/**
 * The mark written for the deletion of a message object, if any, which the deletion forgets when it fails. It answers
 * once.
 */
export function detachOwnDeleteMark(message: object): string | null {
	const value = attachedMarks.get(message) ?? null;
	attachedMarks.delete(message);
	return value;
}

/**
 * Who asked for a bulk deletion: the moderator of `/prune`, or the bot and the feature that did it.
 */
export interface OwnBulkDeleter {
	userId: Snowflake;
	source?: OwnDeleteSource;
}

/**
 * The key of a message of a bulk deletion. Who asked is kept under each message of the batch, with the size of the
 * batch, so the event of the deletion finds it from the messages it lists and tells whether it lists all of them.
 */
function getBulkKey(channelId: Snowflake, messageId: Snowflake) {
	return `wolfstar:logs:own-bulk:${channelId}:${messageId}`;
}

/**
 * What the messages of two bulk deletions that share a message are marked with: their logs cannot tell whose they are,
 * and name nobody.
 */
const BulkConflict = 'conflict';

/**
 * Takes the marks of the messages a bulk deletion lists, all of them in one step, or none when one of them has no mark
 * (it was not the deletion of the bot that marked the others). It answers the marks taken.
 */
const TakeBulkScript = `
-- take
local values = {}
for i = 1, #KEYS do
	local value = redis.call('GET', KEYS[i])
	if not value then return {} end
	values[i] = value
end
redis.call('DEL', unpack(KEYS))
return values
`;

/**
 * Marks the messages of a bulk deletion in one step: when any of them is marked already (another bulk deletion shares
 * it), every one is marked as a conflict instead, and the script answers 1.
 */
const MarkBulkScript = `
local clash = 0
for i = 1, #KEYS do
	if redis.call('EXISTS', KEYS[i]) == 1 then clash = 1 end
end
local value = ARGV[1]
if clash == 1 then value = ARGV[2] end
for i = 1, #KEYS do
	redis.call('SET', KEYS[i], value, 'EX', ARGV[3])
end
return clash
`;

/**
 * How a bulk deletion was marked, see {@linkcode markOwnBulkDelete}.
 */
export type OwnBulkMark = { status: 'marked'; value: string } | { status: 'conflict' } | { status: 'unavailable' };

/**
 * Remembers who asked for a bulk deletion the bot is about to make, under each of its messages, so its log says so
 * whichever process handles the event (with the broker on, a worker).
 *
 * @returns `marked` with the mark written, which is the only one the deletion may forget; `conflict` when a message of
 * the batch was already marked by another bulk deletion, all its messages then being logged with nobody named;
 * `unavailable` without a connection, or when Redis fails, when the context of the process is the one left.
 */
export async function markOwnBulkDelete(channelId: Snowflake, messageIds: readonly Snowflake[], deleter: OwnBulkDeleter): Promise<OwnBulkMark> {
	const { redis } = container;
	if (redis?.status !== 'ready' || messageIds.length === 0) return { status: 'unavailable' };

	const keys = messageIds.map((id) => getBulkKey(channelId, id));
	const value = `${deleter.userId}|${messageIds.length}|${deleter.source ? encodeOwnDeleteSource(deleter.source) : ''}`;
	try {
		// Checked and written in one step, so two bulk deletions marked at the same moment cannot both find no mark:
		const conflict = (await redis.eval(MarkBulkScript, keys.length, ...keys, value, BulkConflict, OwnDeleteSeconds)) === 1;
		return conflict ? { status: 'conflict' } : { status: 'marked', value };
	} catch (error) {
		container.logger.error(`[Logs] Could not mark the bulk deletion in ${channelId}:`, error);
		return { status: 'unavailable' };
	}
}

/**
 * Who asked for a bulk deletion of the bot, from the marks of the messages its event lists, see
 * {@linkcode markOwnBulkDelete}; `conflict` when two could be this one, or when the event lists only some messages of
 * the batch, and `null` when a message the event lists has no mark, the deletion then being of somebody else. It answers
 * once: the marks are taken.
 */
export async function takeOwnBulkDelete(
	channelId: Snowflake,
	messageIds: readonly Snowflake[]
): Promise<OwnBulkDeleter | typeof BulkConflict | null> {
	const { redis } = container;
	if (redis?.status !== 'ready' || messageIds.length === 0) return null;

	try {
		// Read and taken in one step, so a conflict another bulk deletion writes meanwhile is not lost, and only when every
		// message the event lists was marked: a message of the event the bot did not mark means another deletion made it.
		const keys = messageIds.map((id) => getBulkKey(channelId, id));
		const values = (await redis.eval(TakeBulkScript, keys.length, ...keys)) as string[];
		if (values.length === 0) return null;

		const marks = new Set(values);
		if (marks.size > 1 || marks.has(BulkConflict)) return BulkConflict;

		const [userId, size, ...rest] = [...marks][0].split('|');
		if (!userId) return null;
		// Some messages of the batch only: the batch of the bot with some of them already gone, or another bot deleting
		// some of them while the request of the bot was on its way. Nothing tells the two apart, so nobody is named:
		if (Number(size) !== messageIds.length) return BulkConflict;

		const source = rest.join('|');
		const decoded = source === '' ? null : decodeOwnDeleteSource(source);
		return decoded === null ? { userId } : { userId, source: decoded };
	} catch (error) {
		container.logger.error(`[Logs] Could not read the mark of the bulk deletion in ${channelId}:`, error);
		return null;
	}
}

/**
 * Forgets a bulk deletion the bot did not make after all, see {@linkcode markOwnBulkDelete}: only the marks it wrote,
 * `value`, so the marks of another bulk deletion stay.
 */
export async function forgetOwnBulkDelete(channelId: Snowflake, messageIds: readonly Snowflake[], value: string): Promise<void> {
	const { redis } = container;
	if (redis?.status !== 'ready' || messageIds.length === 0) return;

	try {
		// Compared and deleted in one step, so the marks another bulk deletion wrote meanwhile stay:
		const keys = messageIds.map((id) => getBulkKey(channelId, id));
		await redis.eval(ForgetScript, keys.length, ...keys, value);
	} catch (error) {
		container.logger.error(`[Logs] Could not forget the mark of the bulk deletion in ${channelId}:`, error);
	}
}

/**
 * The `Deleted by` line of the log of a deleted message: the moderator of a report, the bot for everything else, and
 * the feature that deleted it.
 */
export function getOwnDeleteLine(t: Translator, source: OwnDeleteSource): string {
	const userId =
		source.kind === 'report' || source.kind === 'automodReview' || source.kind === 'prune' ? source.moderatorId : process.env.CLIENT_ID;
	return t('events/messages:logDeletedBy', { user: userMention(userId), source: t(DeleteSourceKeys[source.kind]) });
}

/**
 * The name of the feature that deleted messages, for the log of a bulk deletion.
 */
export function getOwnDeleteSourceName(t: Translator, source: OwnDeleteSource): string {
	return t(DeleteSourceKeys[source.kind]);
}
