import {
	decodeOwnDeleteSource,
	deleteMarkedMessage,
	encodeOwnDeleteSource,
	getOwnDeleteLine,
	forgetOwnBulkDelete,
	markOwnBulkDelete,
	confirmOwnMessageDelete,
	forgetOwnMessageDelete,
	markOwnMessageDelete,
	takeOwnBulkDelete,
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
		set: vi.fn(async (name: string, value: string, _mode: string, seconds: number, condition?: string) => {
			if (condition === 'NX' && stored.has(name)) return null;
			if (condition === 'XX' && !stored.has(name)) return null;
			stored.set(name, { value, seconds });
			return 'OK';
		}),
		eval: vi.fn(async (script: string, keyCount: number, ...args: string[]) => {
			// The script that marks a bulk deletion: every key, the mark, the conflict and the seconds.
			if (script.includes('EXISTS')) {
				const keys = args.slice(0, keyCount);
				const [value, conflict, seconds] = args.slice(keyCount);
				const clash = keys.some((key) => stored.has(key));
				for (const key of keys) stored.set(key, { value: clash ? conflict : value, seconds: Number(seconds) });
				return clash ? 1 : 0;
			}

			// The script that takes the marks of a bulk deletion: all of them, or none when a message has no mark.
			if (script.includes('-- take')) {
				const keys = args.slice(0, keyCount);
				if (!keys.every((key) => stored.has(key))) return [];
				const values = keys.map((key) => stored.get(key)!.value);
				for (const key of keys) stored.delete(key);
				return values;
			}

			// The scripts that forget marks: every key that still holds the value given.
			const keys = args.slice(0, keyCount);
			const expected = args[keyCount];
			return keys.filter((name) => stored.get(name)?.value === expected && stored.delete(name)).length;
		}),
		get: vi.fn(async (name: string) => stored.get(name)?.value ?? null),
		mget: vi.fn(async (...names: string[]) => names.map((name) => stored.get(name)?.value ?? null)),
		pipeline: () => {
			const queued: (() => void)[] = [];
			const pipeline = {
				set: (name: string, value: string, _mode: string, seconds: number) => {
					queued.push(() => void stored.set(name, { value, seconds }));
					return pipeline;
				},
				del: (name: string) => {
					queued.push(() => void stored.delete(name));
					return pipeline;
				},
				exec: async () => {
					for (const run of queued) run();
					return [];
				}
			};
			return pipeline;
		},
		getdel: vi.fn(async (name: string) => {
			const entry = stored.get(name);
			stored.delete(name);
			return entry?.value ?? null;
		}),
		del: vi.fn(async (...names: string[]) => names.filter((name) => stored.delete(name)).length)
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

	test('GIVEN a mark THEN it is pending for 30 seconds, confirmed once the deletion is made, and taken once', async () => {
		const mark = await markOwnMessageDelete(channelId, messageId, { kind: 'honeypot' });
		expect(stored.get(key)).toEqual({ value: 'pending:honeypot', seconds: 30 });
		await confirmOwnMessageDelete(channelId, messageId, mark!);
		expect(stored.get(key)?.value).toBe('honeypot');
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
			expect(stored.get(key)?.value).toBe('pending:autodelete');
		});
		await expect(deleteMarkedMessage(channelId, messageId, { kind: 'autodelete' }, 'Auto delete')).resolves.toBe(true);
		expect(remove).toHaveBeenCalledWith(channelId, messageId, 'Auto delete');
		// Discord deleted it: the mark is confirmed for the log.
		expect(stored.get(key)?.value).toBe('autodelete');
	});

	test('GIVEN a deletion Discord refuses THEN the mark is forgotten and the error thrown', async () => {
		remove.mockRejectedValue(apiError(RESTJSONErrorCodes.MissingPermissions));
		await expect(deleteMarkedMessage(channelId, messageId, { kind: 'autodelete' })).rejects.toBeInstanceOf(DiscordAPIError);
		expect(stored.has(key)).toBe(false);
	});

	test('GIVEN a message another deletion of the bot already made THEN its mark stays for the log of that deletion', async () => {
		await markOwnMessageDelete(channelId, messageId, { kind: 'automod', ruleId: 'first' });
		remove.mockRejectedValue(apiError(RESTJSONErrorCodes.UnknownMessage));
		await expect(deleteMarkedMessage(channelId, messageId, { kind: 'autodelete' })).rejects.toBeInstanceOf(DiscordAPIError);
		expect(stored.get(key)?.value).toBe('pending:automod:first');
	});

	test('GIVEN a message its author deleted just before THEN the mark this deletion wrote is forgotten', async () => {
		remove.mockRejectedValue(apiError(RESTJSONErrorCodes.UnknownMessage));
		await expect(deleteMarkedMessage(channelId, messageId, { kind: 'report', moderatorId: '5' })).rejects.toBeInstanceOf(DiscordAPIError);
		expect(stored.has(key)).toBe(false);
	});

	test('GIVEN a mark already there THEN another is not written over it', async () => {
		await markOwnMessageDelete(channelId, messageId, { kind: 'automod', ruleId: 'first' });
		await expect(markOwnMessageDelete(channelId, messageId, { kind: 'honeypot' })).resolves.toBeNull();
		expect(stored.get(key)?.value).toBe('pending:automod:first');
	});

	test('GIVEN a deletion still pending when its event comes THEN the log waits for it to be confirmed', async () => {
		const mark = await markOwnMessageDelete(channelId, messageId, { kind: 'report', moderatorId: '5' });
		setTimeout(() => void confirmOwnMessageDelete(channelId, messageId, mark!), 30);
		await expect(takeOwnMessageDelete(channelId, messageId, { timeout: 1000, interval: 10 })).resolves.toEqual({
			kind: 'report',
			moderatorId: '5'
		});
	});

	test('GIVEN a deletion that fails while its event is handled, the author having deleted the message THEN nobody is named', async () => {
		const mark = await markOwnMessageDelete(channelId, messageId, { kind: 'report', moderatorId: '5' });
		setTimeout(() => void forgetOwnMessageDelete(channelId, messageId, mark!), 30);
		await expect(takeOwnMessageDelete(channelId, messageId, { timeout: 1000, interval: 10 })).resolves.toBeNull();
	});

	test('GIVEN a deletion still pending when the log gives up THEN nobody is named', async () => {
		await markOwnMessageDelete(channelId, messageId, { kind: 'honeypot' });
		await expect(takeOwnMessageDelete(channelId, messageId, { timeout: 50, interval: 10 })).resolves.toBeNull();
	});

	test('GIVEN a bulk deletion THEN who asked is kept under each of its messages and read back once', async () => {
		await expect(markOwnBulkDelete(channelId, ['9', '3', '5'], { userId: '5' })).resolves.toEqual({ status: 'marked', value: '5|' });
		await expect(takeOwnBulkDelete(channelId, ['5', '3', '9'])).resolves.toEqual({ userId: '5' });
		await expect(takeOwnBulkDelete(channelId, ['5', '3', '9'])).resolves.toBeNull();
	});

	test('GIVEN a bulk deletion whose oldest message was already gone THEN its event still finds who asked', async () => {
		await markOwnBulkDelete(channelId, ['3', '4', '5'], { userId: '5', source: { kind: 'autopurge' } });
		await expect(takeOwnBulkDelete(channelId, ['4', '5'])).resolves.toEqual({ userId: '5', source: { kind: 'autopurge' } });
	});

	test('GIVEN two bulk deletions of the same messages marked at the same moment THEN neither is named', async () => {
		const marks = await Promise.all([
			markOwnBulkDelete(channelId, ['3', '4'], { userId: '5' }),
			markOwnBulkDelete(channelId, ['3', '4'], { userId: '6' })
		]);
		expect(marks.map((mark) => mark.status).sort()).toEqual(['conflict', 'marked']);
		await expect(takeOwnBulkDelete(channelId, ['3', '4'])).resolves.toBe('conflict');
	});

	test('GIVEN an event that lists a message the bulk deletion did not mark THEN another deletion made it, and the marks stay', async () => {
		await markOwnBulkDelete(channelId, ['1', '2', '3'], { userId: '5' });
		await expect(takeOwnBulkDelete(channelId, ['2', '3', '4'])).resolves.toBeNull();
		await expect(takeOwnBulkDelete(channelId, ['1', '2', '3'])).resolves.toEqual({ userId: '5' });
	});

	test('GIVEN two bulk deletions that share a message THEN neither is named', async () => {
		await markOwnBulkDelete(channelId, ['3', '4'], { userId: '5' });
		await expect(markOwnBulkDelete(channelId, ['3', '6'], { userId: '6' })).resolves.toEqual({ status: 'conflict' });
		await expect(takeOwnBulkDelete(channelId, ['3', '4'])).resolves.toBe('conflict');
	});

	test('GIVEN a failed bulk deletion whose marks another one turned into a conflict meanwhile THEN the conflict stays', async () => {
		const mark = await markOwnBulkDelete(channelId, ['3', '4'], { userId: '5' });
		// The other bulk deletion turns the marks into a conflict before the failed one forgets its own, which it does in
		// one step, so no write can come between its check and its deletion:
		await markOwnBulkDelete(channelId, ['3', '4'], { userId: '6' });
		await forgetOwnBulkDelete(channelId, ['3', '4'], mark.status === 'marked' ? mark.value : '');
		await expect(takeOwnBulkDelete(channelId, ['3', '4'])).resolves.toBe('conflict');
	});

	test('GIVEN a failed bulk deletion THEN only the mark it wrote is forgotten', async () => {
		await markOwnBulkDelete(channelId, ['3', '4'], { userId: '5' });
		await forgetOwnBulkDelete(channelId, ['3', '4'], '6|');
		await expect(takeOwnBulkDelete(channelId, ['3', '4'])).resolves.toEqual({ userId: '5' });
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

describe('own message deletions when Redis fails', () => {
	const channelId = '254360814063058945';
	const messageId = '254360814063058946';
	const remove = vi.fn(async () => undefined);
	const failure = async () => Promise.reject(new Error('OOM command not allowed'));
	let previousRedis: unknown;
	let previousGateway: unknown;

	beforeEach(() => {
		previousRedis = (container as any).redis;
		previousGateway = container.gatewayClient;
		(container as any).redis = { status: 'ready', set: vi.fn(failure), get: vi.fn(failure), getdel: vi.fn(failure), del: vi.fn(failure) };
		container.gatewayClient = { messages: { delete: remove } } as never;
		remove.mockClear();
	});

	afterEach(() => {
		(container as any).redis = previousRedis;
		container.gatewayClient = previousGateway as never;
	});

	test('GIVEN a mark Redis refuses THEN the message is deleted anyway', async () => {
		await expect(deleteMarkedMessage(channelId, messageId, { kind: 'honeypot' })).resolves.toBe(true);
		expect(remove).toHaveBeenCalledWith(channelId, messageId, undefined);
	});

	test('GIVEN a read Redis refuses THEN nobody is named', async () => {
		await expect(takeOwnMessageDelete(channelId, messageId)).resolves.toBeNull();
	});
});
