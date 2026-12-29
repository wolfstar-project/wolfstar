import { bulkDeleteChannelMessages } from '#lib/moderation/cleanup/messages';
import type { BulkDeleter } from '#lib/moderation/cleanup/messages';
import { collectMemberMessages } from '#lib/moderation/histories';
import { container } from '@wolfstar/http-framework';
import type { Guild } from '@wolfstar/plugin-gateway';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * Groups messages by their channel, in the order the channels first come, since a bulk deletion is made a channel at a
 * time.
 *
 * @param messages - The messages, each with its channel.
 */
function groupMessagesByChannel<Message extends { channelId: Snowflake }>(messages: ReadonlyArray<Message>): Map<Snowflake, Array<Message>> {
	const byChannel = new Map<Snowflake, Array<Message>>();
	for (const message of messages) {
		const list = byChannel.get(message.channelId);
		if (list === undefined) {
			byChannel.set(message.channelId, [message]);
		} else {
			list.push(message);
		}
	}
	return byChannel;
}

/**
 * Deletes what a member sent from a time on: the latest page of the channels the bot can read, as `/archive` reads
 * them, deleted in bulk a channel at a time. A channel that fails is logged and the others are still cleaned.
 *
 * @param guild - The guild.
 * @param userId - The member whose messages go.
 * @param since - The time, in milliseconds, from which their messages go.
 * @param deleter - Who asked, which the log of each deletion says.
 * @param tag - The tag of the lines of the log, such as `[Honeypot]`.
 * @param canDeleteIn - Whether the messages of a channel may go, when who asked is limited to some channels; every
 * channel by default. A channel it refuses is left as it is.
 * @returns How many messages were deleted.
 */
export async function deleteMemberMessagesSince(
	guild: Guild,
	userId: Snowflake,
	since: number,
	deleter: BulkDeleter,
	tag: string,
	canDeleteIn: (channelId: Snowflake) => Promise<boolean> = async () => true
): Promise<number> {
	const messages = (await collectMemberMessages(guild, userId)).filter((message) => message.createdAt >= since);
	if (messages.length === 0) {
		return 0;
	}

	let deleted = 0;
	for (const [channelId, list] of groupMessagesByChannel(messages)) {
		try {
			if (!(await canDeleteIn(channelId))) {
				container.logger.debug(`${tag} Left what ${userId} sent in ${channelId} of the guild ${guild.id}: who asked cannot delete there`);
				continue;
			}
			deleted += await bulkDeleteChannelMessages(guild.id, channelId, list, deleter);
		} catch (error) {
			container.logger.error(`${tag} Could not delete what ${userId} sent in ${channelId} of the guild ${guild.id}:`, error);
		}
	}
	return deleted;
}
