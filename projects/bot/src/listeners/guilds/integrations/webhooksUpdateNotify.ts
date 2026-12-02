import { sendSimpleLog } from '#lib/moderation/logs/simple';
import { Colors } from '#utils/constants';
import { channelMention } from '@discordjs/formatters';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import { AuditLogEvent, type GatewayWebhooksUpdateDispatchData } from 'discord-api-types/v10';

/**
 * Logs that the webhooks of a channel changed. Discord only says which channel, not which webhook nor what changed, so
 * the log says the channel and nothing more. The webhooks the bot makes for its own logs (`logs.webhooks`) are changes
 * too, and are logged as the others.
 */
@RegisterAsDispatchListener('webhooksUpdate')
export class UserListener extends EventGatewayListener<'webhooksUpdate'> {
	public async run(data: GatewayWebhooksUpdateDispatchData) {
		await sendSimpleLog(
			data.guild_id,
			'logsIntegrations',
			(t) => ({
				color: Colors.Yellow,
				author: data.channel_id,
				lines: [t('events/guilds-logs:fieldChannel', { value: channelMention(data.channel_id) })],
				footer: t('events/guilds-logs:webhooksUpdate')
			}),
			{ changedBy: getWebhookKeys(data.channel_id) }
		);
	}
}

/**
 * The entries of the webhooks of a channel, which are remembered by the channel, the only thing the event says.
 */
function getWebhookKeys(channelId: string) {
	// One event of the webhooks of a channel is one creation, update or deletion: the three are alternatives, of which one
	// entry is taken, and the others stay for the logs of their own events.
	return [AuditLogEvent.WebhookCreate, AuditLogEvent.WebhookUpdate, AuditLogEvent.WebhookDelete].map((action) => ({
		action,
		targetId: channelId,
		group: 'webhooks'
	}));
}
