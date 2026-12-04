import { resolveOnErrorCodes } from '#common';
import { hasGuildSettings } from '#lib/database';
import { addSetupCommand } from '#lib/guild-setup/command';
import { renderSetupAnnouncement } from '#lib/guild-setup/render';
import { renderSetupWelcome } from '#lib/guild-setup/welcome';
import { createTranslator, type Translator } from '#lib/structures/commands/utils';
import { DiscordSnowflake } from '@sapphire/snowflake';
import { messageLink } from '@discordjs/formatters';
import { container } from '@wolfstar/http-framework';
import { fetchT } from '@wolfstar/plugin-i18next';
import type { Guild } from '@wolfstar/plugin-gateway';
import { AuditLogEvent, ChannelType, RESTJSONErrorCodes, type Snowflake } from 'discord-api-types/v10';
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

const IgnoredCodes = [RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions, RESTJSONErrorCodes.UnknownChannel] as const;

/**
 * The channels the bot tries to post in, the system channel first and then every text channel in the server.
 */
async function getCandidateChannels(guild: Guild): Promise<Snowflake[]> {
	const channels = await container.gatewayClient.api.guilds.getChannels(guild.id);
	const text = channels
		.filter((channel) => channel.type === ChannelType.GuildText)
		.sort((a, b) => getPosition(a) - getPosition(b))
		.map((channel) => channel.id);
	return [...new Set([...(guild.systemChannelId === null ? [] : [guild.systemChannelId]), ...text])];
}

function getPosition(channel: object): number {
	return 'position' in channel && typeof channel.position === 'number' ? channel.position : 0;
}

/**
 * Posts the message with the button that opens the setup.
 *
 * @returns The link to the message, or `null` when the bot could post in no channel.
 */
async function postAnnouncement(guild: Guild, t: Translator): Promise<string | null> {
	const body = renderSetupAnnouncement(t, guild.id);
	for (const channelId of await getCandidateChannels(guild)) {
		const sent = await resolveOnErrorCodes(container.gatewayClient.api.channels.createMessage(channelId, body), ...IgnoredCodes);
		if (sent !== null) return messageLink(channelId, sent.id, guild.id);
	}
	return null;
}

/**
 * How long before the join an entry of the audit log may be dated, since the clock of the process and the one of
 * Discord are not the same.
 */
const InviteClockSkew = minutes(1);

/**
 * Who added the bot to the server, from the audit log: the member who manages it and invited the bot. Only the entry of
 * this invite counts, so a server that removed the bot and invited it again does not thank who invited it before.
 *
 * @returns The user, or `null` when the audit log cannot be read or does not name them, and the owner is thanked.
 */
async function findInviter(guild: Guild): Promise<Snowflake | null> {
	const log = await container.gatewayClient.api.guilds
		.getAuditLogs(guild.id, { action_type: AuditLogEvent.BotAdd, limit: 10 })
		.catch((error: unknown) => {
			// The owner is thanked instead, a welcome is worth more than knowing who to send it to:
			container.logger.debug(`[Setup] Could not read the audit log of ${guild.id}, thanking the owner:`, error);
			return null;
		});
	const since = (guild.joinedTimestamp ?? Date.now()) - InviteClockSkew;
	const entry = log?.audit_log_entries.find(
		(entry) =>
			entry.action_type === AuditLogEvent.BotAdd &&
			entry.target_id === process.env.CLIENT_ID &&
			DiscordSnowflake.timestampFrom(entry.id) >= since
	);
	return entry?.user_id ?? null;
}

/**
 * Thanks who added the bot, or the owner when the audit log does not say, in a direct message that points to `/setup`.
 */
async function thankInviter(guild: Guild, t: Translator, setupUrl: string): Promise<boolean> {
	const { api } = container.gatewayClient;
	const userId = (await findInviter(guild)) ?? guild.ownerId;
	const channel = await resolveOnErrorCodes(api.users.createDM(userId), RESTJSONErrorCodes.CannotSendMessagesToThisUser);
	if (channel === null) return false;
	const sent = await resolveOnErrorCodes(
		api.channels.createMessage(channel.id, renderSetupWelcome(t, { userId, guildId: guild.id, guildName: guild.name, setupUrl })),
		RESTJSONErrorCodes.CannotSendMessagesToThisUser
	);
	return sent !== null;
}

/**
 * Offers the first setup to a server the bot just joined: `/setup` in that server, one message with a button that opens
 * it, in the system channel or the first channel the bot can write in, and a direct message that thanks who added the
 * bot (the owner when the audit log does not say) and points to `/setup`.
 *
 * @remarks A server that has settings already, one the bot joined a while ago (a reconnect), and one that was offered
 * the setup within the last week get nothing. The invite asks for no permission, so the bot posts where everyone can.
 *
 * @returns Whether a message was sent, in the server or in private.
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

	// The messages point to the command, so the server has it before anything is sent:
	await addSetupCommand(guild.id).catch((error) => {
		container.logger.warn(`[Setup] Could not add /setup to ${guild.id}:`, error);
	});

	const t = createTranslator(await fetchT(guild));
	const announcement = await postAnnouncement(guild, t);
	const posted = announcement !== null;
	if (!posted) container.logger.debug(`[Setup] Could not post the setup in any channel of ${guild.id}`);

	// The button of the direct message leads to the setup, or to the server when there is no message to show:
	const thanked = await thankInviter(guild, t, announcement ?? `https://discord.com/channels/${guild.id}`);
	if (!thanked) container.logger.debug(`[Setup] Could not thank who added the bot to ${guild.id} in a direct message`);
	if (!posted && !thanked) container.logger.warn(`[Setup] Could not tell ${guild.id} about the setup in a channel nor in private`);
	return posted || thanked;
}
