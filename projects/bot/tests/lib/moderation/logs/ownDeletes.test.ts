import {
	decodeOwnDeleteSource,
	deleteMarkedMessage,
	encodeOwnDeleteSource,
	getOwnDeleteLine,
	markOwnMessageDelete,
	takeOwnMessageDelete,
	type OwnDeleteSource
} from '#lib/moderation/logs/ownDeletes';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';

describe('own message deletions', () => {
	const channelId = '254360814063058945';
	const messageId = '254360814063058946';
	const key = `wolfstar:logs:own-delete:${channelId}:${messageId}`;

	const stored = new Map<string, { value: string; seconds: number }>();
	const redis = {
		status: 'ready',
		set: vi.fn(async (name: string, value: string, _mode: string, seconds: number) => void stored.set(name, { value, seconds })),
		getdel: vi.fn(async (name: string) => {
			const entry = stored.get(name);
			stored.delete(name);
			return entry?.value ?? null;
		}),
		del: vi.fn(async (name: string) => Number(stored.delete(name)))
	};
	const remove = vi.fn();

	function apiError(code: RESTJSONErrorCodes) {
		return new DiscordAPIError({ code, message: 'error' }, code, 404, 'DELETE', '/channels', {});
	}

	let previousRedis: unknown;
	let previousGateway: unknown;
	beforeEach(() => {
		previousRedis = (container as any).redis;
		previousGateway = container.gatewayClient;
		(container as any).redis = redis;
		container.gatewayClient = { messages: { delete: remove } } as never;
		stored.clear();
		vi.clearAllMocks();
		vi.stubEnv('CLIENT_ID', '266624760782258186');
	});

	afterEach(() => {
		(container as any).redis = previousRedis;
		container.gatewayClient = previousGateway as never;
		vi.unstubAllEnvs();
	});

	const sources: OwnDeleteSource[] = [
		{ kind: 'automod', ruleId: 'r1' },
		{ kind: 'honeypot' },
		{ kind: 'autodelete' },
		{ kind: 'autopurge' },
		{ kind: 'report', moderatorId: '5' },
		{ kind: 'prune', moderatorId: '5' }
	];

	test.each(sources)('GIVEN the source $kind THEN it encodes and decodes to itself', (source) => {
		expect(decodeOwnDeleteSource(encodeOwnDeleteSource(source))).toEqual(source);
	});

	test('GIVEN an unknown value THEN it decodes to null', () => {
		expect(decodeOwnDeleteSource('something')).toBeNull();
		expect(decodeOwnDeleteSource('report:')).toBeNull();
	});

	test('GIVEN a mark THEN it is kept 30 seconds and taken once', async () => {
		await markOwnMessageDelete(channelId, messageId, { kind: 'honeypot' });
		expect(stored.get(key)).toEqual({ value: 'honeypot', seconds: 30 });
		await expect(takeOwnMessageDelete(channelId, messageId)).resolves.toEqual({ kind: 'honeypot' });
		await expect(takeOwnMessageDelete(channelId, messageId)).resolves.toBeNull();
	});

	test('GIVEN no ready connection THEN nothing is marked nor taken', async () => {
		redis.status = 'end';
		await markOwnMessageDelete(channelId, messageId, { kind: 'honeypot' });
		await expect(takeOwnMessageDelete(channelId, messageId)).resolves.toBeNull();
		expect(redis.set).not.toHaveBeenCalled();
		redis.status = 'ready';
	});

	test('GIVEN a deletion THEN the message is marked before it is deleted', async () => {
		remove.mockImplementation(async () => {
			expect(stored.get(key)?.value).toBe('autodelete');
		});
		await expect(deleteMarkedMessage(channelId, messageId, { kind: 'autodelete' }, 'Auto delete')).resolves.toBe(true);
		expect(remove).toHaveBeenCalledWith(channelId, messageId, 'Auto delete');
		expect(stored.has(key)).toBe(true);
	});

	test('GIVEN a deletion Discord refuses THEN the mark is forgotten and the error thrown', async () => {
		remove.mockRejectedValue(apiError(RESTJSONErrorCodes.MissingPermissions));
		await expect(deleteMarkedMessage(channelId, messageId, { kind: 'autodelete' })).rejects.toBeInstanceOf(DiscordAPIError);
		expect(stored.has(key)).toBe(false);
	});

	test('GIVEN a message somebody else deleted first THEN the mark is forgotten, the deletion was not the bot', async () => {
		remove.mockRejectedValue(apiError(RESTJSONErrorCodes.UnknownMessage));
		await expect(deleteMarkedMessage(channelId, messageId, { kind: 'autodelete' })).rejects.toBeInstanceOf(DiscordAPIError);
		expect(stored.has(key)).toBe(false);
	});

	test('GIVEN a report source THEN the line names the moderator', () => {
		const t = vi.fn((name: string, options?: Record<string, unknown>) =>
			options ? `${name}|${String(options.user)}|${String(options.source)}` : name
		);
		expect(getOwnDeleteLine(t as never, { kind: 'report', moderatorId: '5' })).toBe(
			'events/messages:logDeletedBy|<@5>|events/messages:deleteSourceReport'
		);
	});

	test('GIVEN a source of the bot THEN the line names the bot', () => {
		const t = vi.fn((name: string, options?: Record<string, unknown>) =>
			options ? `${name}|${String(options.user)}|${String(options.source)}` : name
		);
		expect(getOwnDeleteLine(t as never, { kind: 'automod', ruleId: 'r1' })).toBe(
			'events/messages:logDeletedBy|<@266624760782258186>|events/messages:deleteSourceAutomod'
		);
	});
});
