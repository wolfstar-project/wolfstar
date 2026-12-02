import { readSettings } from '#lib/database';
import type { GuildTextBasedChannel } from '#lib/moderation/managers';
import { fetchGuildT } from '#lib/moderation/common';
import { getOwnDeleteSourceName, takeOwnBulkDelete } from '#lib/moderation/logs/ownDeletes';
import { createTranslator } from '#lib/structures/commands/utils';
import type { GuildMessage } from '#lib/types';
import { Colors } from '#utils/constants';
import { formatMessage, formatTimestamp } from '#utils/formatters';
import { getLogger } from '#utils/functions';
import { EmbedBuilder } from '@discordjs/builders';
import { channelMention, messageLink, userMention } from '@discordjs/formatters';
import { EventGatewayListener, snowflakeTimestamp, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { AttachmentPayload, Message } from '@wolfstar/plugin-gateway';
import { fetchT, type AnyNamespace, type TFunction } from '@wolfstar/plugin-i18next';
import type { GatewayMessageDeleteBulkDispatchData, Snowflake } from 'discord-api-types/v10';

@RegisterAsDispatchListener('messageDeleteBulk')
export class UserListener extends EventGatewayListener<'messageDeleteBulk'> {
	public async run(cachedMessages: Message[], data: GatewayMessageDeleteBulkDispatchData) {
		if (!data.guild_id) return;

		const guild = await this.container.gatewayClient.guilds.resolve(data.guild_id);
		if (!guild) return;

		const logger = await getLogger(guild);

		const channel = (await this.container.gatewayClient.channels.resolve(data.channel_id)) as GuildTextBasedChannel | null;
		if (!channel) return logger.prune.unset(data.channel_id);

		const messages = data.ids.map((id) => ({ id, message: cachedMessages.find((message) => message.id === id) ?? null }) as BulkMessageEntry);
		// A bulk deletion of the bot is kept in Redis, so the process that made it need not be this one; any other is
		// looked up in the context of this process, then in the audit log:
		const own = await takeOwnBulkDelete(data.channel_id, data.ids);
		// Two bulk deletions of the bot that could be this one name nobody:
		const contextPromise = own === null ? logger.prune.wait(data.channel_id) : Promise.resolve(own === 'conflict' ? null : own);

		const settings = await readSettings(guild);
		await logger.send({
			key: 'logsPrune',
			channelId: settings.logsPrune,
			condition: () =>
				!settings.logsIgnoreMessages.some((id) => id === channel.id || channel.parentId === id) &&
				!settings.logsIgnoreAll.some((id) => id === channel.id || channel.parentId === id),
			makeMessage: async () => {
				const t = await fetchGuildT(guild);
				const context = await contextPromise;
				const description = context
					? t('events/messages:messageDeleteBulk', {
							author: userMention(context.userId),
							channel: channelMention(channel.id),
							count: messages.length
						})
					: t('events/messages:messageDeleteBulkUnknown', {
							channel: channelMention(channel.id),
							count: messages.length
						});
				// A feature of the bot that deleted them says which, a moderator is named by the line above:
				const source = context?.source
					? t('events/messages:messageDeleteBulkSource', {
							source: getOwnDeleteSourceName(createTranslator(await fetchT(guild)), context.source)
						})
					: null;

				const embed = new EmbedBuilder()
					.setFooter({ text: t('events/messages:messageDeleteBulkFooter') })
					.setDescription(source === null ? description : `${description}\n${source}`)
					.setColor(Colors.Brown)
					.setTimestamp();

				return { embeds: [embed], files: [await this.generateAttachment(t, channel.id, guild.id, messages)] };
			},
			onAbort: () => logger.prune.unset(data.channel_id)
		});
	}

	private async generateAttachment(
		t: TFunction<AnyNamespace>,
		channelId: Snowflake,
		guildId: Snowflake,
		messages: readonly BulkMessageEntry[]
	): Promise<AttachmentPayload> {
		const header = t('commands/moderation:pruneLogHeader');
		const entries = await Promise.all(
			messages.map(async (entry) =>
				entry.message
					? formatMessage(t, entry.message)
					: `${formatTimestamp(t, snowflakeTimestamp(entry.id))} ${messageLink(channelId, entry.id, guildId)}`
			)
		);
		const processed = entries.reverse().join('\n\n');

		const buffer = Buffer.from(`${header}\n\n${processed}`);
		return { attachment: buffer, name: 'prune.txt' };
	}
}

interface BulkMessageEntry {
	id: string;
	message: GuildMessage | null;
}
