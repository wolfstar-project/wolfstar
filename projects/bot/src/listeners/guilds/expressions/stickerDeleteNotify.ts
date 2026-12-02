import { sendSimpleLog } from '#lib/moderation/logs/simple';
import { AuditLogEvent } from 'discord-api-types/v10';
import { Colors } from '#utils/constants';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { Sticker } from '@wolfstar/plugin-gateway';

@RegisterAsDispatchListener('stickerDelete')
export class UserListener extends EventGatewayListener<'stickerDelete'> {
	public async run(sticker: Sticker) {
		if (!sticker.guildId) return;

		await sendSimpleLog(
			sticker.guildId,
			'logsExpressions',
			(t) => ({
				color: Colors.Red,
				author: `${sticker.name} (${sticker.id})`,
				lines: [sticker.description ? t('events/guilds-logs:fieldDescription', { value: sticker.description }) : null],
				footer: t('events/guilds-logs:stickerDelete')
			}),
			{ changedBy: [{ action: AuditLogEvent.StickerDelete, targetId: sticker.id }] }
		);
	}
}
