import { getChangedByLine, rememberAuditExecutor, waitForAuditExecutor } from '#lib/moderation/audit/executors';
import { container } from '@wolfstar/http-framework';
import { AuditLogEvent } from 'discord-api-types/v10';

describe('audit executors', () => {
	const guildId = '254360814063058944';
	const channelId = '254360814063058945';
	const key = { action: AuditLogEvent.ChannelDelete, targetId: channelId };
	const storedKey = `wolfstar:audit:executor:${guildId}:${AuditLogEvent.ChannelDelete}:${channelId}`;

	const stored = new Map<string, { value: string; seconds: number }>();
	const mget = vi.fn(async (...keys: string[]) => keys.map((name) => stored.get(name)?.value ?? null));
	const redis = {
		status: 'ready',
		mget,
		// The consume script: deletes the key only when it still holds the value read.
		eval: async (_script: string, _keys: number, name: string, expected: string) =>
			stored.get(name)?.value === expected ? Number(stored.delete(name)) : 0,
		pipeline: () => {
			const queued: [string, string, number][] = [];
			const pipeline = {
				set: (name: string, value: string, _mode: string, seconds: number) => {
					queued.push([name, value, seconds]);
					return pipeline;
				},
				exec: async () => {
					for (const [name, value, seconds] of queued) stored.set(name, { value, seconds });
					return [];
				}
			};
			return pipeline;
		}
	};

	const logger = (canView = true) => ({ guild: { id: guildId }, canViewAuditLogs: vi.fn(async () => canView) }) as never;

	let previous: unknown;
	beforeEach(() => {
		previous = (container as any).redis;
		(container as any).redis = redis;
		redis.status = 'ready';
		stored.clear();
		mget.mockClear();
		vi.useFakeTimers();
	});

	afterEach(() => {
		(container as any).redis = previous;
		vi.useRealTimers();
	});

	test('GIVEN an executor THEN it is kept for 30 seconds under the action and the target', async () => {
		await rememberAuditExecutor(guildId, [key], '7', Date.now());
		expect(stored.get(storedKey)).toEqual({ value: `7:${Date.now()}`, seconds: 30 });
	});

	test('GIVEN an executor remembered before the wait THEN it is returned without waiting', async () => {
		await rememberAuditExecutor(guildId, [key], '7', Date.now());
		await expect(waitForAuditExecutor(logger(), [key])).resolves.toBe('7');
		expect(mget).toHaveBeenCalledTimes(1);
	});

	test('GIVEN an executor remembered 1 second into the wait THEN it is returned', async () => {
		const promise = waitForAuditExecutor(logger(), [key]);
		await vi.advanceTimersByTimeAsync(1000);
		await rememberAuditExecutor(guildId, [key], '7', Date.now());
		await vi.advanceTimersByTimeAsync(250);
		await expect(promise).resolves.toBe('7');
	});

	test('GIVEN no executor THEN it gives up after 3 seconds', async () => {
		const promise = waitForAuditExecutor(logger(), [key]);
		let settled = false;
		void promise.then(() => (settled = true));
		await vi.advanceTimersByTimeAsync(2500);
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1000);
		await expect(promise).resolves.toBeNull();
	});

	test('GIVEN an executor of an entry made more than 5 seconds before the wait THEN it is not taken for this change', async () => {
		await rememberAuditExecutor(guildId, [key], '7', Date.now() - 10_000);
		const promise = waitForAuditExecutor(logger(), [key]);
		await vi.advanceTimersByTimeAsync(3000);
		await expect(promise).resolves.toBeNull();
	});

	test('GIVEN an older entry and a newer one THEN the newer one is taken', async () => {
		const other = { action: AuditLogEvent.ChannelOverwriteDelete, targetId: channelId };
		await rememberAuditExecutor(guildId, [key], '7', Date.now() - 10_000);
		await rememberAuditExecutor(guildId, [other], '8', Date.now());
		await expect(waitForAuditExecutor(logger(), [key, other])).resolves.toBe('8');
	});

	test('GIVEN a bot without View Audit Log THEN it answers null without reading Redis', async () => {
		await expect(waitForAuditExecutor(logger(false), [key])).resolves.toBeNull();
		expect(mget).not.toHaveBeenCalled();
	});

	test('GIVEN no ready connection THEN remembering does nothing and waiting answers null', async () => {
		redis.status = 'end';
		await rememberAuditExecutor(guildId, [key], '7', Date.now());
		expect(stored.size).toBe(0);
		await expect(waitForAuditExecutor(logger(), [key])).resolves.toBeNull();
		expect(mget).not.toHaveBeenCalled();
	});

	test('GIVEN no keys THEN nobody is waited for', async () => {
		await expect(waitForAuditExecutor(logger(), [])).resolves.toBeNull();
		expect(mget).not.toHaveBeenCalled();
	});

	test('GIVEN two keys THEN the one that is set wins', async () => {
		const other = { action: AuditLogEvent.ChannelOverwriteDelete, targetId: channelId };
		await rememberAuditExecutor(guildId, [other], '8', Date.now());
		await expect(waitForAuditExecutor(logger(), [key, other])).resolves.toBe('8');
	});

	test('GIVEN an executor THEN the line mentions them', async () => {
		await rememberAuditExecutor(guildId, [key], '7', Date.now());
		const t = vi.fn((name: string, options?: Record<string, unknown>) => `${name} ${String(options?.moderator)}`);
		await expect(getChangedByLine(t as never, logger(), [key])).resolves.toBe('events/guilds-logs:changedBy <@7>');
	});

	test('GIVEN no executor THEN there is no line', async () => {
		const t = vi.fn();
		await expect(getChangedByLine(t as never, logger(false), [key])).resolves.toBeNull();
		expect(t).not.toHaveBeenCalled();
	});
});

describe('audit executors when Redis fails or a log already took the entry', () => {
	const guildId = '254360814063058944';
	const key = { action: AuditLogEvent.ChannelUpdate, targetId: '254360814063058945' };
	const logger = { guild: { id: guildId }, canViewAuditLogs: async () => true } as never;
	let previous: unknown;

	beforeEach(() => {
		previous = (container as any).redis;
	});

	afterEach(() => {
		(container as any).redis = previous;
	});

	test('GIVEN Redis refusing the write THEN remembering does not throw', async () => {
		(container as any).redis = {
			status: 'ready',
			pipeline: () => ({
				set() {
					return this;
				},
				exec: async () => Promise.reject(new Error('OOM'))
			})
		};
		await expect(rememberAuditExecutor(guildId, [key], '7', Date.now())).resolves.toBeUndefined();
	});

	test('GIVEN Redis refusing the read THEN nobody is named', async () => {
		(container as any).redis = { status: 'ready', mget: async () => Promise.reject(new Error('timeout')) };
		await expect(waitForAuditExecutor(logger, [key])).resolves.toBeNull();
	});

	test('GIVEN an entry a log already took THEN the next change of the same channel does not take it again', async () => {
		const stored = new Map<string, string>([[`wolfstar:audit:executor:${guildId}:${key.action}:${key.targetId}`, `7:${Date.now()}`]]);
		(container as any).redis = {
			status: 'ready',
			mget: async (...names: string[]) => names.map((name) => stored.get(name) ?? null),
			eval: async (_script: string, _keys: number, name: string, expected: string) =>
				stored.get(name) === expected ? Number(stored.delete(name)) : 0
		};
		await expect(waitForAuditExecutor(logger, [key])).resolves.toBe('7');
		await expect(waitForAuditExecutor(logger, [key], { timeout: 0 })).resolves.toBeNull();
	});

	test('GIVEN a newer entry written after the read THEN the older one is not taken and the newer one stays', async () => {
		const name = `wolfstar:audit:executor:${guildId}:${key.action}:${key.targetId}`;
		const stored = new Map<string, string>([[name, `7:${Date.now()}`]]);
		(container as any).redis = {
			status: 'ready',
			mget: async (...names: string[]) => {
				const values = names.map((entry) => stored.get(entry) ?? null);
				// Another worker writes the entry of the next change right after this read:
				stored.set(name, `8:${Date.now()}`);
				return values;
			},
			eval: async (_script: string, _keys: number, entry: string, expected: string) =>
				stored.get(entry) === expected ? Number(stored.delete(entry)) : 0
		};
		await expect(waitForAuditExecutor(logger, [key])).resolves.toBeNull();
		expect(stored.get(name)).toMatch(/^8:/);
	});
});

describe('audit executors matched to the change', () => {
	const guildId = '254360814063058944';
	const channelId = '254360814063058945';
	const update = { action: AuditLogEvent.ChannelUpdate, targetId: channelId };
	const overwrite = { action: AuditLogEvent.ChannelOverwriteUpdate, targetId: channelId };
	const name = (key: { action: AuditLogEvent; targetId: string }) => `wolfstar:audit:executor:${guildId}:${key.action}:${key.targetId}`;
	const logger = { guild: { id: guildId }, canViewAuditLogs: async () => true } as never;
	const stored = new Map<string, string>();
	let previous: unknown;

	beforeEach(() => {
		previous = (container as any).redis;
		stored.clear();
		(container as any).redis = {
			status: 'ready',
			mget: async (...names: string[]) => names.map((entry) => stored.get(entry) ?? null),
			eval: async (_script: string, _keys: number, entry: string, expected: string) =>
				stored.get(entry) === expected ? Number(stored.delete(entry)) : 0
		};
	});

	afterEach(() => {
		(container as any).redis = previous;
	});

	test('GIVEN entries of two people for the same change window THEN nobody is named', async () => {
		stored.set(name(update), `7:${Date.now() - 1000}`);
		stored.set(name(overwrite), `8:${Date.now()}`);
		await expect(waitForAuditExecutor(logger, [update, overwrite], { timeout: 0 })).resolves.toBeNull();
	});

	test('GIVEN an entry made 4 seconds before the wait THEN it is not taken for this change', async () => {
		stored.set(name(update), `7:${Date.now() - 4000}`);
		await expect(waitForAuditExecutor(logger, [update], { timeout: 0 })).resolves.toBeNull();
	});

	test('GIVEN two logs reading the same entry at once THEN only the one that consumes it names its executor', async () => {
		stored.set(name(update), `7:${Date.now()}`);
		const results = await Promise.all([
			waitForAuditExecutor(logger, [update], { timeout: 0 }),
			waitForAuditExecutor(logger, [update], { timeout: 0 })
		]);
		expect(results.sort()).toEqual(['7', null].sort());
	});

	test('GIVEN an entry made 2.5 seconds before the wait THEN it is not taken for this change', async () => {
		stored.set(name(update), `7:${Date.now() - 2500}`);
		await expect(waitForAuditExecutor(logger, [update], { timeout: 0 })).resolves.toBeNull();
	});

	test('GIVEN the two entries of one change by one person THEN both are consumed', async () => {
		stored.set(name(update), `7:${Date.now()}`);
		stored.set(name(overwrite), `7:${Date.now()}`);
		await expect(waitForAuditExecutor(logger, [update, overwrite], { timeout: 0 })).resolves.toBe('7');
		expect(stored.size).toBe(0);
	});
});
