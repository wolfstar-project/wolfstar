import { getScheduledEventLines } from '#lib/moderation/logs/events';
import { sendSimpleLog } from '#lib/moderation/logs/simple';
import { Colors } from '#utils/constants';
import { readTimeFormat } from '#utils/functions';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { GuildScheduledEvent } from '@wolfstar/plugin-gateway';

@RegisterAsDispatchListener('guildScheduledEventCreate')
export class UserListener extends EventGatewayListener<'guildScheduledEventCreate'> {
	public async run(event: GuildScheduledEvent) {
		const timeFormat = await readTimeFormat(event.guildId);
		await sendSimpleLog(event.guildId, 'logsEvents', (t) => ({
			color: Colors.Green,
			author: `${event.name} (${event.id})`,
			lines: getScheduledEventLines(t, event, timeFormat),
			footer: t('events/guilds-logs:eventCreate')
		}));
	}
}
