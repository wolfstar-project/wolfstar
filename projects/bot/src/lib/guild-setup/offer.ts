import { resolveOnErrorCodes } from '#common';
import { hasGuildSettings } from '#lib/database';
import { addSetupCommand } from '#lib/guild-setup/command';
import { renderSetupAnnouncement } from '#lib/guild-setup/render';
import { createTranslator, type Translator } from '#lib/structures/commands/utils';
import { container } from '@wolfstar/http-framework';
import { fetchT } from '@wolfstar/plugin-i18next';
import type { Guild } from '@wolfstar/plugin-gateway';
import { ChannelType, MessageFlags, RESTJSONErrorCodes, type Snowflake } from 'discord-api-types/v10';
import { days, minutes } from 'wolfstar-shared';

/**
 * How long after it joined a server the bot still offers it the setup. Discord sends a guild again when the shard
 * reconnects, with the time the bot joined, which tells the two apart.
 */
const OfferWindow = minutes(5);

/**
 * How long the offer is remembered, so a server gets one message however many processes see it join. A server the bot
 * left and joined again later is offered again.
 */
const OfferedSeconds = days(7) / 1000;

/**
 * How many text channels of the server the bot tries after the system channel, since the bot cannot tell which ones it can
 * write in before it tries.
 */
const FallbackChannels = 10;

const IgnoredCodes = [RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions, RESTJSONErrorCodes.UnknownChannel] as const;

/**
 * The channels the bot tries to post in, the system channel first and then the first text channels of the server.
 */
async function getCandidateChannels(guild: Guild): Promise<Snowflake[]> {
	const channels = await container.gatewayClient.api.guilds.getChannels(guild.id);
	const text = channels
		.filter((channel) => channel.type === ChannelType.GuildText)
		.sort((a, b) => getPosition(a) - getPosition(b))
		.map((channel) => channel.id)
		.slice(0, FallbackChannels);
	return [...new Set([...(guild.systemChannelId === null ? [] : [guild.systemChannelId]), ...text])];
}

function getPosition(channel: object): number {
	return 'position' in channel && typeof channel.position === 'number' ? channel.position : 0;
}

async function postAnnouncement(guild: Guild, t: Translator): Promise<boolean> {
	const body = renderSetupAnnouncement(t, guild.id);
	for (const channelId of await getCandidateChannels(guild)) {
		const sent = await resolveOnErrorCodes(container.gatewayClient.api.channels.createMessage(channelId, body), ...IgnoredCodes);
		if (sent !== null) return true;
	}
	return false;
}

/**
 * Tells the owner, in a direct message, that the bot could not post anywhere and how to start the setup.
 */
async function messageOwner(guild: Guild, t: Translator): Promise<boolean> {
	const { api } = container.gatewayClient;
	const channel = await resolveOnErrorCodes(api.users.createDM(guild.ownerId), RESTJSONErrorCodes.CannotSendMessagesToThisUser);
	if (channel === null) return false;
	const sent = await resolveOnErrorCodes(
		api.channels.createMessage(channel.id, {
			content: t('commands/setup:announcementOwner', { name: guild.name }),
			flags: MessageFlags.SuppressNotifications,
			allowed_mentions: { parse: [] }
		}),
		RESTJSONErrorCodes.CannotSendMessagesToThisUser
	);
	return sent !== null;
}

/**
 * Offers the first setup to a server the bot just joined: `/setup` in that server, and one message with a button that
 * opens it, in the system channel or the first channel the bot can write in, or a direct message to the owner when it
 * can write in none.
 *
 * @remarks A server that has settings already, one the bot joined a while ago (a reconnect), and one that was offered
 * the setup within the last week get nothing. The invite asks for no permission, so the bot posts where everyone can.
 *
 * @returns Whether a message was sent.
 */
export async function offerGuildSetup(guild: Guild): Promise<boolean> {
	const skip = (reason: string) => {
		container.logger.debug(`[Setup] Not offering the setup to ${guild.id}: ${reason}`);
		return false;
	};

	if (!guild.available) return skip('the server is not available');
	if (guild.joinedTimestamp !== null && Date.now() - guild.joinedTimestamp > OfferWindow) return skip('the bot joined a while ago');
	if (await hasGuildSettings(guild.id)) return skip('the server has settings');

	// Several processes can see the same guild join, only the first one to mark it offers:
	const first = await container.redis.set(`wolfstar:setup:offered:${guild.id}`, '1', 'EX', OfferedSeconds, 'NX');
	if (first === null) return skip('it was offered the setup within the last week');

	// The owner's message points to the command, so the server has it before anything is sent:
	await addSetupCommand(guild.id).catch((error) => container.logger.warn(`[Setup] Could not add /setup to ${guild.id}:`, error));

	const t = createTranslator(await fetchT(guild));
	if (await postAnnouncement(guild, t)) return true;

	container.logger.debug(`[Setup] Could not post the setup in any channel of ${guild.id}, telling the owner`);
	const told = await messageOwner(guild, t);
	if (!told) container.logger.warn(`[Setup] Could not tell the owner of ${guild.id} about the setup either`);
	return told;
}
