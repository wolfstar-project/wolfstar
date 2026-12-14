import { getMissingPermissionBits, getPermissionNames } from '#lib/guild-errors/entries';
import { recordGuildError } from '#lib/guild-errors/store';
import { container } from '@wolfstar/http-framework';
import { isThreadChannel } from '@wolfstar/http-framework-utilities/gateway';
import { computePermissionsIn } from '@wolfstar/plugin-gateway';
import type { AnyChannel } from '@wolfstar/plugin-gateway';
import { PermissionFlagsBits, RESTJSONErrorCodes } from 'discord-api-types/v10';

/**
 * The permissions the bot needs to send a log with embeds in a channel: the one to send in a thread is not the one to
 * send in a text channel.
 */
export function getLogPermissions(channel: AnyChannel): bigint {
	const send = isThreadChannel(channel) ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages;
	return PermissionFlagsBits.ViewChannel | send | PermissionFlagsBits.EmbedLinks;
}

/**
 * The permissions of `required` the bot lacks in a channel.
 */
export async function readMissingPermissionsIn(channel: AnyChannel & { guildId: string }, required: bigint): Promise<bigint> {
	const me = await container.gatewayClient.members.fetchMe(channel.guildId);
	const granted = await computePermissionsIn(channel, me);
	return getMissingPermissionBits(granted.bitField, required);
}

/**
 * Records in the error log of the guild that a log was not sent to its channel because the bot lacks permissions there.
 *
 * @param missing - The permissions the bot lacks; nothing is recorded when there are none.
 */
export async function recordMissingLogPermissions(guildId: string, key: string, channelId: string, missing: bigint): Promise<void> {
	if (missing === 0n) {
		return;
	}
	await recordGuildError(guildId, {
		source: { _tag: 'Log', key },
		cause: { _tag: 'MissingPermissions', permissions: getPermissionNames(missing) },
		channelId
	});
}

/**
 * Records in the error log of the guild that a log was not sent: the channel of its setting is gone (and the setting
 * was cleared), or Discord refused the message.
 */
export async function recordLogFailure(guildId: string, key: string, channelId: string, code: RESTJSONErrorCodes): Promise<void> {
	await recordGuildError(guildId, {
		source: { _tag: 'Log', key },
		cause: code === RESTJSONErrorCodes.UnknownChannel ? { _tag: 'ChannelDeleted' } : { _tag: 'DiscordRefused', code },
		channelId
	});
}
