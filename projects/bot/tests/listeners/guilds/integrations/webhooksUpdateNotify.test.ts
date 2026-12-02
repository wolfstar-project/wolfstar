import { sendSimpleLog } from '#lib/moderation/logs/simple';
import { UserListener } from '#root/listeners/guilds/integrations/webhooksUpdateNotify';
import { AuditLogEvent } from 'discord-api-types/v10';

vi.mock('#lib/moderation/logs/simple', () => ({ sendSimpleLog: vi.fn(async () => undefined) }));

describe('webhooksUpdateNotify', () => {
	const listener = Object.create(UserListener.prototype) as UserListener;

	test('GIVEN the webhooks of a channel that changed THEN its log waits for one entry of the three kinds, alternatives of one another', async () => {
		await listener.run({ guild_id: '1', channel_id: '2' } as never);
		expect(sendSimpleLog).toHaveBeenCalledWith('1', 'logsIntegrations', expect.any(Function), {
			changedBy: [AuditLogEvent.WebhookCreate, AuditLogEvent.WebhookUpdate, AuditLogEvent.WebhookDelete].map((action) => ({
				action,
				targetId: '2',
				group: 'webhooks'
			}))
		});
	});
});
