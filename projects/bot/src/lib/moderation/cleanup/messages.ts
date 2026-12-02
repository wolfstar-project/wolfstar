import type { BooleanFn } from 'wolfstar-shared';
import { deleteMarkedMessage, forgetOwnBulkDelete, markOwnBulkDelete, type OwnBulkDeleter, type OwnBulkMark } from '#lib/moderation/logs/ownDeletes';
import type { PruneLoggerTypeManager } from '#lib/moderation/managers/loggers/PruneLoggerTypeManager';
import { getLogger } from '#utils/functions';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import type { Message } from '@wolfstar/plugin-gateway';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';
import { setTimeout as sleep } from 'node:timers/promises';

export interface FetchChannelMessagesOptions {
	/** How many messages to collect at most. */
	limit: number;
	/** Whether the history is read before or after {@linkcode positionId}, the latest messages when it has none. */
	position: 'before' | 'after';
	positionId?: string | undefined;
	/** Which messages are collected. */
	filter: BooleanFn<[Message]>;
}

/**
 * The most pages of a hundred messages a scan reads, so a filter that finds nothing does not read a whole channel.
 */
const MaximumPages = 10;

/**
 * Collects the messages of a channel that pass a filter, reading its history a page at a time.
 *
 * @remarks It reads until it collected enough, the history ended or {@linkcode MaximumPages} pages were read, and waits
 * between the pages, since Discord rate limits the history requests.
 */
export async function fetchChannelMessages(channelId: string, options: FetchChannelMessagesOptions): Promise<Message[]> {
	const { limit, position, filter } = options;
	const { messages: manager } = container.gatewayClient;

	const collected = new Map<string, Message>();
	let cursor = options.positionId;
	let remaining = limit;

	for (let pages = 0; remaining > 0 && pages < MaximumPages; pages++) {
		const page = await manager.list(channelId, { limit: 100, [position]: cursor });
		if (page.length === 0) break;

		const sorted = [...page].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
		for (const message of sorted) {
			if (remaining <= 0) break;
			if (!filter(message)) continue;

			collected.set(message.id, message);
			remaining--;
		}

		// The next page starts where this one ended, whatever it had to collect: the messages a filter looks for may
		// be further away, and a cursor on a collected message would read the ones between them again.
		cursor = position === 'before' ? sorted.at(-1)!.id : sorted[0].id;
		if (remaining > 0 && page.length === 100) await sleep(2000);
		else break;
	}

	return [...collected.values()];
}

/**
 * Who asked for a bulk deletion: the moderator of `/prune`, or the bot and the feature that did it.
 */
export type BulkDeleter = OwnBulkDeleter;

/**
 * How long a batch waits for the log of the one before it to take who asked, see {@linkcode bulkDeleteChannelMessages}.
 */
const PruneContextWait = 2_000;

/**
 * Deletes messages of a channel in bulk, a hundred at a time, ignoring the ones that were deleted in the meantime.
 *
 * @remarks The prune logger is told who asked before each batch, since each batch is a bulk deletion of its own whose
 * log waits for it, and holds one per channel: a batch waits (2 seconds at most) for the log of the one before it to
 * take it, so the log of every batch says who asked and why. A batch of one message is not a bulk deletion for
 * Discord, which sends the event of a single deletion: that message is marked instead, as the bot marks every message
 * of a member it deletes (`deleteMarkedMessage`).
 * @returns How many messages were deleted.
 */
export async function bulkDeleteChannelMessages(
	guildId: string,
	channelId: string,
	messages: readonly Pick<Message, 'id'>[],
	deleter: BulkDeleter
): Promise<number> {
	const logger = await getLogger(guildId);
	const { messages: manager } = container.gatewayClient;
	const ids = messages.map((message) => message.id);
	let deleted = 0;

	for (let i = 0; i < ids.length; i += 100) {
		const batch = ids.slice(i, i + 100);
		let mark: OwnBulkMark = { status: 'unavailable' };
		try {
			if (batch.length === 1) {
				await deleteMarkedMessage(channelId, batch[0], deleter.source ?? { kind: 'prune', moderatorId: deleter.userId });
				deleted++;
				continue;
			}

			// Who asked is kept in Redis for the log of this batch, whichever process handles its event; without Redis, the
			// context of this process, which holds one per channel, is set once the log of the batch before took its own:
			mark = await markOwnBulkDelete(channelId, batch, deleter);
			// Two bulk deletions starting at the same message are logged with nobody named, see `markOwnBulkDelete`:
			if (mark.status === 'unavailable') {
				if (i > 0) await waitForPruneContextTaken(logger.prune, channelId);
				logger.prune.set(channelId, { ...deleter });
			}

			deleted += (await manager.bulkDelete(channelId, batch, true)).size;
		} catch (error) {
			if (batch.length > 1) {
				if (mark.status === 'marked') await forgetOwnBulkDelete(channelId, batch, mark.value);
				else if (mark.status === 'unavailable') logger.prune.unset(channelId);
			}

			if (!(error instanceof DiscordAPIError) || error.code !== RESTJSONErrorCodes.UnknownMessage) throw error;
		}
	}

	return deleted;
}

/**
 * Waits until the log of the bulk deletion before took who asked for it, 2 seconds at most: a log with no channel set,
 * or handled by another process, never does.
 */
async function waitForPruneContextTaken(prune: Pick<PruneLoggerTypeManager, 'isSet'>, channelId: string) {
	const deadline = Date.now() + PruneContextWait;
	while (prune.isSet(channelId) && Date.now() < deadline) await sleep(50);
}
