import { resolveOnErrorCodes } from '#common';
import { fetchGuildT } from '#lib/moderation/common';
import { getMissingVerificationChannelPermissions } from '#lib/verification/permissions';
import type { VerificationMessageState } from '#lib/verification/readiness';
import { renderVerificationMessage } from '#lib/verification/render';
import { verificationErr, verificationOk } from '#lib/verification/result';
import type { VerificationResult } from '#lib/verification/result';
import { announceVerificationChange } from '#lib/verification/store';
import { withSharedLock } from '#utils/locks';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { ButtonStyle, ChannelType, ComponentType, RESTJSONErrorCodes } from 'discord-api-types/v10';
import type { APIMessageTopLevelComponent, Snowflake } from 'discord-api-types/v10';
import { fetchVerificationMessage, setVerificationMessage, writeVerification } from 'wolfstar-database';
import type { VerificationMessage } from 'wolfstar-database';

/**
 * Where the verification message of a guild is, and whether the one it had was edited rather than posted again.
 */
export interface PostedVerificationMessage {
	readonly channelId: Snowflake;
	readonly messageId: Snowflake;
	readonly edited: boolean;
}

/**
 * Posts the verification message of a guild in a channel, or edits the one that is there. One in another channel is
 * deleted once the new one is remembered.
 *
 * @remarks The new message is posted first and the guarded write remembers it: a write that loses to another editor
 * deletes the new one, so the guild never has two. It runs under a lock of the guild, so two posts at once do not make
 * each other fail.
 *
 * @param guildId - The guild.
 * @param channelId - Where to post it, `null` for the channel the message is in.
 * @param revision - The revision the editor showed, `null` for the one the database has.
 */
export function postVerificationMessage(
	guildId: Snowflake,
	channelId: Snowflake | null,
	revision: number | null = null
): Promise<VerificationResult<PostedVerificationMessage>> {
	return withSharedLock(`verification:${guildId}`, async () => {
		const guild = await container.gatewayClient.guilds.resolve(guildId);
		if (guild === null) {
			return verificationErr('UnknownGuild', 'The bot is not in the guild.');
		}

		const previous = await fetchVerificationMessage(container.prisma.orm, guildId);
		const target = channelId ?? previous.channelId;
		if (target === null) {
			return verificationErr('NoChannel', 'The guild has no verification message, and no channel was given to post it in.');
		}
		if (revision !== null && revision !== previous.revision) {
			return verificationErr('Stale', 'The verification changed since it was read.');
		}

		const problem = await getVerificationChannelProblem(guildId, target);
		if (problem?.code === 'NotTextChannel') {
			return verificationErr('UnknownChannel', 'The channel is not a text channel of the guild.');
		}
		if (problem !== null) {
			return verificationErr('MissingPermissions', `The bot is missing ${problem.missing.join(', ')} in the channel.`);
		}

		const body = renderVerificationMessage(await fetchGuildT(guild), guildId);
		const { api } = container.gatewayClient;
		try {
			if (previous.channelId === target && previous.messageId !== null) {
				// A message deleted by hand is not there to edit: a new one is posted.
				const edited = await resolveOnErrorCodes(
					api.channels.editMessage(target, previous.messageId, body),
					RESTJSONErrorCodes.UnknownMessage
				);
				if (edited !== null) {
					return verificationOk({ channelId: target, messageId: previous.messageId, edited: true });
				}
			}

			const { id: messageId } = await api.channels.createMessage(target, body);
			const write = await writeVerification(container.prisma, guildId, previous.revision, setVerificationMessage(target, messageId));
			if (!write.ok) {
				await deleteVerificationMessage(target, messageId);
				return verificationErr('Stale', 'The verification changed while the message was posted.');
			}

			if (previous.channelId !== null && previous.messageId !== null) {
				await deleteVerificationMessage(previous.channelId, previous.messageId);
			}
			announceVerificationChange(guildId);
			return verificationOk({ channelId: target, messageId, edited: false });
		} catch (error) {
			if (error instanceof DiscordAPIError) {
				return verificationErr('Refused', error.message);
			}
			throw error;
		}
	});
}

/**
 * Forgets the verification message of a guild, whose channel was deleted.
 *
 * @returns Whether the message was in that channel.
 */
export function forgetVerificationMessage(guildId: Snowflake, channelId: Snowflake): Promise<boolean> {
	return withSharedLock(`verification:${guildId}`, async () => {
		const message = await fetchVerificationMessage(container.prisma.orm, guildId);
		if (message.channelId !== channelId) {
			return false;
		}

		// A write of the panel or of the dashboard in between makes this one refuse: the button is posted again by hand.
		const write = await writeVerification(container.prisma, guildId, message.revision, setVerificationMessage(null, null));
		return write.ok;
	});
}

/**
 * Deletes a verification message, which may be gone already, or be in a channel the bot no longer reads.
 */
async function deleteVerificationMessage(channelId: Snowflake, messageId: Snowflake) {
	await resolveOnErrorCodes(
		container.gatewayClient.api.channels.deleteMessage(channelId, messageId),
		RESTJSONErrorCodes.UnknownMessage,
		RESTJSONErrorCodes.UnknownChannel,
		RESTJSONErrorCodes.MissingAccess
	);
}

/**
 * Reads what the verification message of a guild is, when it is still there: the one of the old Join Guard has a link and
 * no button, see `VerificationMessageState`.
 */
export async function readVerificationMessageState({
	channelId,
	messageId
}: Pick<VerificationMessage, 'channelId' | 'messageId'>): Promise<VerificationMessageState> {
	if (channelId === null || messageId === null) {
		return 'None';
	}

	const message = await resolveOnErrorCodes(
		container.gatewayClient.api.channels.getMessage(channelId, messageId),
		RESTJSONErrorCodes.UnknownMessage,
		RESTJSONErrorCodes.UnknownChannel,
		RESTJSONErrorCodes.MissingAccess
	);
	return message === null ? 'None' : hasCustomButton(message.components ?? []) ? 'Button' : 'Link';
}

function hasCustomButton(components: ReadonlyArray<APIMessageTopLevelComponent>): boolean {
	return components.some(
		(row) =>
			row.type === ComponentType.ActionRow &&
			row.components.some((component) => component.type === ComponentType.Button && component.style !== ButtonStyle.Link)
	);
}

/**
 * Why a channel cannot take the logs of the verification, or its message:
 * - `NotTextChannel`: it is not a text or an announcement channel of the guild.
 * - `MissingPermissions`: the bot lacks some of View Channel, Send Messages and Embed Links there.
 */
export type VerificationChannelProblem =
	| { readonly code: 'NotTextChannel' }
	| { readonly code: 'MissingPermissions'; readonly missing: ReadonlyArray<string> };

/**
 * Checks a channel the verification posts in.
 *
 * @returns The problem, `null` when the bot can post there.
 */
export async function getVerificationChannelProblem(guildId: Snowflake, channelId: Snowflake): Promise<VerificationChannelProblem | null> {
	const channel = await resolveOnErrorCodes(
		container.gatewayClient.channels.fetch(channelId),
		RESTJSONErrorCodes.UnknownChannel,
		RESTJSONErrorCodes.MissingAccess
	);
	if (channel === null || !('guildId' in channel) || channel.guildId !== guildId) {
		return { code: 'NotTextChannel' };
	}
	if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
		return { code: 'NotTextChannel' };
	}

	const missing = await getMissingVerificationChannelPermissions(guildId, channelId);
	if (missing === null) {
		return { code: 'NotTextChannel' };
	}
	return missing.length === 0 ? null : { code: 'MissingPermissions', missing };
}
