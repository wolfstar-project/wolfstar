import { createClient } from '#lib/Client';
import { container } from '@wolfstar/http-framework';
import { GatewayDispatchEvents, MessageType } from 'discord-api-types/v10';
import type { GatewayMessageCreateDispatchData } from 'discord-api-types/v10';
import type { Redis } from 'ioredis';

vi.mock('#lib/database/legacy', () => ({ runLegacyMigration: vi.fn() }));
vi.mock('#lib/i18n/options', () => ({ parseInternationalizationOptions: vi.fn() }));
vi.mock('#utils/listenerTracing', () => ({ traceClientListeners: vi.fn() }));
vi.mock('@wolfstar/plugin-scheduled-tasks', () => ({ scheduledTasks: () => ({ name: 'test-tasks' }) }));

const MessageLifetime = 48 * 60 * 60 * 1000;
const key = '2:3';
const author = { id: '4', username: 'Wolf', discriminator: '0', avatar: null, global_name: null };
const message = {
	id: '3',
	channel_id: '2',
	guild_id: '1',
	content: 'A cached message',
	author,
	timestamp: '2026-12-10T00:00:00.000Z',
	edited_timestamp: null,
	tts: false,
	mention_everyone: false,
	mentions: [],
	mention_roles: [],
	attachments: [],
	embeds: [],
	pinned: false,
	type: MessageType.Default
} satisfies GatewayMessageCreateDispatchData;

describe('the Redis data created by the client', () => {
	const transaction = {
		set: vi.fn().mockReturnThis(),
		zadd: vi.fn().mockReturnThis(),
		zremrangebyscore: vi.fn().mockReturnThis(),
		pexpire: vi.fn().mockReturnThis(),
		exec: vi.fn().mockResolvedValue([])
	};
	const redis = {
		multi: () => transaction,
		xadd: vi.fn().mockResolvedValue('1-0')
	};

	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubEnv('WORKER_COUNT', '0');
		vi.stubEnv('BOT_MODE', 'gateway');
		vi.stubEnv('BROKER_ENABLED', 'true');
		vi.stubEnv('BROKER_MAX_LENGTH', undefined);
		vi.stubEnv('BROKER_STREAM', 'wolfstar:events');
		vi.stubEnv('DISCORD_TOKEN', 'test-token');
		vi.stubEnv('DISCORD_PUBLIC_KEY', '0'.repeat(64));
		container.redis = redis as unknown as Redis;
		createClient();
	});

	afterEach(() => {
		container.gatewayClient.removeAllListeners();
		vi.unstubAllEnvs();
	});

	test('GIVEN a message THEN Redis expires its value and guild index after 48 hours', async () => {
		await container.gatewayClient.cache!.messages!.set(key, message);

		expect(transaction.set).toHaveBeenCalledWith(`wolfstar:cache:messages:${key}`, JSON.stringify(message), 'PX', MessageLifetime);
		expect(transaction.pexpire).toHaveBeenCalledWith('wolfstar:cache:messages:@guild:1', MessageLifetime);
	});

	test('GIVEN a member THEN it remains cached without an expiry', async () => {
		const member = { user: author, guild_id: '1', roles: [], joined_at: null, deaf: false, mute: false, flags: 0 };
		await container.gatewayClient.cache!.members!.set('1:4', member);

		expect(transaction.set).toHaveBeenCalledWith('wolfstar:cache:members:1:4', JSON.stringify(member));
		expect(transaction.pexpire).not.toHaveBeenCalled();
	});

	test.each([undefined, '25000'])('GIVEN a dispatch and limit %s THEN the Redis write bounds the stream', (limit) => {
		if (limit !== undefined) {
			container.gatewayClient.removeAllListeners();
			vi.stubEnv('BROKER_MAX_LENGTH', limit);
			createClient();
		}
		const payload = { id: '3', channel_id: '2', guild_id: '1' };
		container.gatewayClient.emit('dispatch', { t: GatewayDispatchEvents.MessageDelete, d: payload, s: 1, op: 0 }, 0, undefined);

		expect(redis.xadd).toHaveBeenCalledWith(
			'wolfstar:events',
			'MAXLEN',
			'~',
			limit === undefined ? 10_000 : 25_000,
			'*',
			'event',
			'MESSAGE_DELETE',
			'payload',
			Buffer.from(JSON.stringify(payload)).toString('base64'),
			'sequence',
			'1'
		);
	});
});
