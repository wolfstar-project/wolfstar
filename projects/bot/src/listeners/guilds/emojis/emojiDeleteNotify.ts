import { readSettings } from '#lib/database';
import { createTranslator } from '#lib/structures/commands/utils';
import { Colors } from '#utils/constants';
import { getChangedByLine } from '#lib/moderation/audit/executors';
import { getLogger } from '#utils/functions';
import { AuditLogEvent } from 'discord-api-types/v10';
import { EmbedBuilder } from '@discordjs/builders';
import { fetchT } from '@wolfstar/plugin-i18next';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { GuildEmoji } from '@wolfstar/plugin-gateway';

@RegisterAsDispatchListener('emojiDelete')
export class UserListener extends EventGatewayListener<'emojiDelete'> {
	public async run(next: GuildEmoji) {
		// When the event came: the entry of the audit log that explains it is not much older.
		const receivedAt = Date.now();
		const settings = await readSettings(next);
		const logger = await getLogger(next);
		await logger.send({
			key: 'logsEmojiDelete',
			channelId: settings.logsEmojiDelete,
			makeMessage: async () => {
				const t = createTranslator(await fetchT(logger.guild));
				// Who did it, when the audit log says so:
				const changedBy = await getChangedByLine(t, logger, [{ action: AuditLogEvent.EmojiDelete, targetId: next.id }], {
					since: receivedAt
				});

				return new EmbedBuilder()
					.setColor(Colors.Red)
					.setThumbnail(next.imageURL({ size: 256 }))
					.setAuthor({ name: `${next.name} (${next.id})`, iconURL: logger.guild.iconURL({ size: 64, extension: 'png' }) ?? undefined })
					.setDescription(changedBy)
					.setFooter({ text: t('events/guilds-logs:emojiDelete') })
					.setTimestamp();
			}
		});
	}
}
