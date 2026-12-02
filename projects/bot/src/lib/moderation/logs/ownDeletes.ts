import type { Translator } from '#lib/structures/commands/utils';
import { userMention } from '@discordjs/formatters';
import { container } from '@wolfstar/http-framework';
import { DiscordAPIError } from '@discordjs/rest';
import { RESTJSONErrorCodes, type Snowflake } from 'discord-api-types/v10';

/**
 * How long a deletion the bot is about to make is remembered, which is how long Discord may take to tell it.
 */
const OwnDeleteSeconds = 30;

/**
 * Why the bot deleted a message of a member: the feature that did, and for a report or `/prune` the moderator who asked.
 */
export type OwnDeleteSource =
	| { kind: 'automod'; ruleId: string }
	| { kind: 'honeypot' }
	| { kind: 'autodelete' }
	| { kind: 'autopurge' }
	| { kind: 'report'; moderatorId: Snowflake }
	| { kind: 'prune'; moderatorId: Snowflake };

const DeleteSourceKeys = {
	automod: 'events/messages:deleteSourceAutomod',
	honeypot: 'events/messages:deleteSourceHoneypot',
	autodelete: 'events/messages:deleteSourceAutoDelete',
	autopurge: 'events/messages:deleteSourceAutoPurge',
	report: 'events/messages:deleteSourceReport',
	prune: 'events/messages:deleteSourcePrune'
} as const satisfies Record<OwnDeleteSource['kind'], string>;

function getKey(channelId: Snowflake, messageId: Snowflake) {
	return `wolfstar:logs:own-delete:${channelId}:${messageId}`;
}

/**
 * Writes a source as it is kept in Redis: `automod:<ruleId>`, `report:<moderatorId>`, or the kind alone.
 */
export function encodeOwnDeleteSource(source: OwnDeleteSource): string {
	switch (source.kind) {
		case 'automod':
			return `automod:${source.ruleId}`;
		case 'report':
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
 * keep the bot from deleting what it has to.
 */
export async function markOwnMessageDelete(channelId: Snowflake, messageId: Snowflake, source: OwnDeleteSource): Promise<void> {
	const { redis } = container;
	if (redis?.status !== 'ready') return;

	try {
		await redis.set(getKey(channelId, messageId), encodeOwnDeleteSource(source), 'EX', OwnDeleteSeconds);
	} catch (error) {
		container.logger.error(`[Logs] Could not mark the deletion of ${messageId} in ${channelId}:`, error);
	}
}

/**
 * Why the bot deleted a message, see {@linkcode markOwnMessageDelete}. It answers once: the mark is taken.
 */
export async function takeOwnMessageDelete(channelId: Snowflake, messageId: Snowflake): Promise<OwnDeleteSource | null> {
	const { redis } = container;
	if (redis?.status !== 'ready') return null;

	try {
		const value = await redis.getdel(getKey(channelId, messageId));
		return value === null ? null : decodeOwnDeleteSource(value);
	} catch (error) {
		container.logger.error(`[Logs] Could not read the mark of the deletion of ${messageId} in ${channelId}:`, error);
		return null;
	}
}

/**
 * Forgets a deletion the bot did not make after all, see {@linkcode markOwnMessageDelete}.
 */
export async function forgetOwnMessageDelete(channelId: Snowflake, messageId: Snowflake): Promise<void> {
	const { redis } = container;
	if (redis?.status !== 'ready') return;

	try {
		await redis.del(getKey(channelId, messageId));
	} catch (error) {
		container.logger.error(`[Logs] Could not forget the mark of the deletion of ${messageId} in ${channelId}:`, error);
	}
}

/**
 * Deletes a message of a member, remembering why first, so the log of the deleted message says who deleted it. This is
 * how the bot deletes what a member wrote: a deletion that skips it is logged as if nobody knew who made it.
 *
 * @remarks The mark is forgotten when Discord refuses, and when the message was already gone, since then it was not
 * the bot that deleted it. The error is thrown again, for the caller to ignore the codes it ignores.
 *
 * @returns `true`, once the message is deleted.
 */
export async function deleteMarkedMessage(channelId: Snowflake, messageId: Snowflake, source: OwnDeleteSource, reason?: string): Promise<true> {
	await markOwnMessageDelete(channelId, messageId, source);
	try {
		await container.gatewayClient.messages.delete(channelId, messageId, reason);
		return true;
	} catch (error) {
		// A message that is already gone was deleted by somebody, maybe another feature of the bot whose mark this is,
		// and its event is not sent twice: the mark is only forgotten when the message is still there.
		if (!isUnknownMessage(error)) await forgetOwnMessageDelete(channelId, messageId);
		throw error;
	}
}

/**
 * The `Deleted by` line of the log of a deleted message: the moderator of a report, the bot for everything else, and
 * the feature that deleted it.
 */
export function getOwnDeleteLine(t: Translator, source: OwnDeleteSource): string {
	const userId = source.kind === 'report' || source.kind === 'prune' ? source.moderatorId : process.env.CLIENT_ID;
	return t('events/messages:logDeletedBy', { user: userMention(userId), source: t(DeleteSourceKeys[source.kind]) });
}

/**
 * The name of the feature that deleted messages, for the log of a bulk deletion.
 */
export function getOwnDeleteSourceName(t: Translator, source: OwnDeleteSource): string {
	return t(DeleteSourceKeys[source.kind]);
}

function isUnknownMessage(error: unknown): boolean {
	return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage;
}
