import { sendSimpleLog } from '#lib/moderation/logs/simple';
import { AuditLogEvent } from 'discord-api-types/v10';
import { Colors } from '#utils/constants';
import { userMention } from '@discordjs/formatters';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { Integration } from '@wolfstar/plugin-gateway';

/**
 * Logs an app or an integration that is added to the server, and who added it.
 */
@RegisterAsDispatchListener('integrationCreate')
export class UserListener extends EventGatewayListener<'integrationCreate'> {
	public async run(integration: Integration) {
		await sendSimpleLog(
			integration.guildId,
			'logsIntegrations',
			(t) => ({
				color: Colors.Green,
				author: `${integration.name} (${integration.id})`,
				lines: [
					t('events/guilds-logs:fieldType', { value: integration.type }),
					integration.user === null ? null : t('events/guilds-logs:fieldCreator', { value: userMention(integration.user.id) })
				],
				footer: t('events/guilds-logs:integrationCreate')
			}),
			{ changedBy: integration.user === null ? getIntegrationCreateKeys(integration) : undefined }
		);
	}
}

/**
 * The entries of an integration that is added: the integration's own, and for an app the one of its bot, whose user
 * is the account of the integration.
 */
function getIntegrationCreateKeys(integration: Integration) {
	return [
		{ action: AuditLogEvent.IntegrationCreate, targetId: integration.id },
		{ action: AuditLogEvent.BotAdd, targetId: integration.account.id }
	];
}
