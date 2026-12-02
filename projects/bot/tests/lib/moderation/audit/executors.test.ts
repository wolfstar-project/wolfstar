import { getChangedByLine, rememberAuditExecutor, waitForAuditExecutor } from '#lib/moderation/audit/executors';
import { container } from '@wolfstar/http-framework';
import { AuditLogEvent } from 'discord-api-types/v10';

const guildId = '254360814063058944';
const channelId = '254360814063058945';
const remove = { action: AuditLogEvent.ChannelDelete, targetId: channelId };
const update = { action: AuditLogEvent.ChannelUpdate, targetId: channelId };
const overwrite = { action: AuditLogEvent.ChannelOverwriteUpdate, targetId: channelId };
const hashName = (key: { action: AuditLogEvent; targetId: string }) => `wolfstar:audit:executor:${guildId}:${key.action}:${key.targetId}`;

/**
 * A Redis that keeps hashes, with the commands the executors use.
 */
function createRedis() {
	const hashes = new Map<string, Map<string, string>>();
	const expires = new Map<string, number>();
	const hgetall = vi.fn(async (name: string) => Object.fromEntries(hashes.get(name) ?? []));
	const redis = {
		status: 'ready',
		hashes,
		expires,
		hgetall,
		hdel: vi.fn(async (name: string, field: string) => Number(hashes.get(name)?.delete(field) ?? false)),
		// The script that remembers an entry: it writes it, removes the ones made before the cut-off and renews the expiry.
		eval: vi.fn(async (_script: string, _keys: number, name: string, field: string, value: string, cutoff: string, seconds: string) => {
			const hash = hashes.get(name) ?? new Map<string, string>();
			hash.set(field, value);
			for (const [entry, stored] of hash) if (Number(stored.split(':')[1]) < Number(cutoff)) hash.delete(entry);
			hashes.set(name, hash);
			expires.set(name, Number(seconds));
			return 1;
		})
	};
	return redis;
}

const logger = (canView = true) => ({ guild: { id: guildId }, canViewAuditLogs: vi.fn(async () => canView) }) as never;

describe('audit executors', () => {
	let redis: ReturnType<typeof createRedis>;
	let previous: unknown;

	beforeEach(() => {
		previous = (container as any).redis;
		redis = createRedis();
		(container as any).redis = redis;
		vi.useFakeTimers();
	});

	afterEach(() => {
		(container as any).redis = previous;
		vi.useRealTimers();
	});

	test('GIVEN an executor THEN it is kept for 30 seconds under the action and the target, by the ID of its entry', async () => {
		await rememberAuditExecutor(guildId, [remove], '7', Date.now(), 'entry');
		expect(redis.hashes.get(hashName(remove))?.get('entry')).toBe(`7:${Date.now()}:`);
		expect(redis.expires.get(hashName(remove))).toBe(30);
	});

	test('GIVEN an executor remembered before the wait THEN it is returned without waiting', async () => {
		await rememberAuditExecutor(guildId, [remove], '7', Date.now(), 'entry');
		await expect(waitForAuditExecutor(logger(), [remove])).resolves.toBe('7');
		expect(redis.hgetall).toHaveBeenCalledTimes(1);
	});

	test('GIVEN an executor remembered 1 second into the wait THEN it is returned', async () => {
		const promise = waitForAuditExecutor(logger(), [remove]);
		await vi.advanceTimersByTimeAsync(1000);
		await rememberAuditExecutor(guildId, [remove], '7', Date.now(), 'entry');
		await vi.advanceTimersByTimeAsync(250);
		await expect(promise).resolves.toBe('7');
	});

	test('GIVEN no executor THEN it gives up after 3 seconds', async () => {
		const promise = waitForAuditExecutor(logger(), [remove]);
		let settled = false;
		void promise.then(() => (settled = true));
		await vi.advanceTimersByTimeAsync(2500);
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1000);
		await expect(promise).resolves.toBeNull();
	});

	test('GIVEN a bot without View Audit Log THEN it answers null without reading Redis', async () => {
		await expect(waitForAuditExecutor(logger(false), [remove])).resolves.toBeNull();
		expect(redis.hgetall).not.toHaveBeenCalled();
	});

	test('GIVEN no ready connection THEN remembering does nothing and waiting answers null', async () => {
		redis.status = 'end';
		await rememberAuditExecutor(guildId, [remove], '7', Date.now(), 'entry');
		expect(redis.hashes.size).toBe(0);
		await expect(waitForAuditExecutor(logger(), [remove])).resolves.toBeNull();
		expect(redis.hgetall).not.toHaveBeenCalled();
	});

	test('GIVEN no keys THEN nobody is waited for', async () => {
		await expect(waitForAuditExecutor(logger(), [])).resolves.toBeNull();
		expect(redis.hgetall).not.toHaveBeenCalled();
	});

	test('GIVEN two parts of a change and only one that came by the deadline THEN its executor is named', async () => {
		await rememberAuditExecutor(guildId, [overwrite], '8', Date.now(), 'entry');
		await expect(waitForAuditExecutor(logger(), [update, overwrite], { timeout: 0 })).resolves.toBe('8');
	});

	test('GIVEN a change of a channel and of its permissions THEN the log waits for both parts and takes both', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'first');
		const promise = waitForAuditExecutor(logger(), [update, overwrite]);
		let settled = false;
		void promise.then(() => (settled = true));
		await vi.advanceTimersByTimeAsync(500);
		expect(settled).toBe(false);
		await rememberAuditExecutor(guildId, [overwrite], '7', Date.now(), 'second');
		await vi.advanceTimersByTimeAsync(250);
		await expect(promise).resolves.toBe('7');
		expect(redis.hashes.get(hashName(update))?.size).toBe(0);
		expect(redis.hashes.get(hashName(overwrite))?.size).toBe(0);
	});

	test('GIVEN an executor of an entry made 2.5 seconds before the wait THEN it is not taken for this change', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now() - 2500, 'entry');
		await expect(waitForAuditExecutor(logger(), [update], { timeout: 0 })).resolves.toBeNull();
	});

	test('GIVEN an entry made when the event came and a log that started waiting 3 seconds later THEN it is taken', async () => {
		const receivedAt = Date.now();
		await rememberAuditExecutor(guildId, [update], '7', receivedAt, 'entry');
		vi.setSystemTime(receivedAt + 3000);
		await expect(waitForAuditExecutor(logger(), [update], { timeout: 0, since: receivedAt })).resolves.toBe('7');
	});

	test('GIVEN an old entry and a recent one of the same person THEN the recent one is taken', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now() - 10_000, 'old');
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'recent');
		await expect(waitForAuditExecutor(logger(), [update], { timeout: 0 })).resolves.toBe('7');
		expect(redis.hashes.get(hashName(update))?.has('old')).toBe(true);
	});

	test('GIVEN two people who changed the same thing a moment apart THEN nobody is named, the newer entry no longer hides the older', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'first');
		await rememberAuditExecutor(guildId, [update], '8', Date.now(), 'second');
		await expect(waitForAuditExecutor(logger(), [update], { timeout: 0 })).resolves.toBeNull();
	});

	test('GIVEN entries of two people under different keys THEN nobody is named', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now() - 1000, 'first');
		await rememberAuditExecutor(guildId, [overwrite], '8', Date.now(), 'second');
		await expect(waitForAuditExecutor(logger(), [update, overwrite], { timeout: 0 })).resolves.toBeNull();
	});

	test('GIVEN the two entries of one change by one person THEN both are consumed', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'first');
		await rememberAuditExecutor(guildId, [overwrite], '7', Date.now(), 'second');
		await expect(waitForAuditExecutor(logger(), [update, overwrite], { timeout: 0 })).resolves.toBe('7');
		expect(redis.hashes.get(hashName(update))?.size).toBe(0);
		expect(redis.hashes.get(hashName(overwrite))?.size).toBe(0);
	});

	test('GIVEN an entry a log already took THEN the next change of the same thing does not take it again', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'entry');
		await expect(waitForAuditExecutor(logger(), [update])).resolves.toBe('7');
		await expect(waitForAuditExecutor(logger(), [update], { timeout: 0 })).resolves.toBeNull();
	});

	test('GIVEN two logs reading the same entry at once THEN only the one that consumes it names its executor', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'entry');
		const results = await Promise.all([
			waitForAuditExecutor(logger(), [update], { timeout: 0 }),
			waitForAuditExecutor(logger(), [update], { timeout: 0 })
		]);
		expect(results.sort()).toEqual(['7', null].sort());
	});

	test('GIVEN a newer entry written after the read THEN it stays for the log of its own change', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'first');
		redis.hgetall.mockImplementationOnce(async (name: string) => {
			const values = Object.fromEntries(redis.hashes.get(name) ?? []);
			// Another worker writes the entry of the next change right after this read:
			redis.hashes.get(name)!.set('second', `8:${Date.now()}`);
			return values;
		});
		await expect(waitForAuditExecutor(logger(), [update], { timeout: 0 })).resolves.toBe('7');
		expect(redis.hashes.get(hashName(update))?.get('second')).toMatch(/^8:/);
	});

	test('GIVEN an entry of a change of other fields of the same channel THEN it is not taken for this change', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'entry', { video_quality_mode: 'q' });
		await expect(waitForAuditExecutor(logger(), [{ ...update, fields: ['name'] }], { timeout: 0 })).resolves.toBeNull();
		expect(redis.hashes.get(hashName(update))?.has('entry')).toBe(true);
	});

	test('GIVEN an entry of a change of the field the log found changed THEN it is taken', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'entry', { name: 'n', topic: 't' });
		await expect(waitForAuditExecutor(logger(), [{ ...update, fields: ['name'] }], { timeout: 0 })).resolves.toBe('7');
	});

	test('GIVEN an entry of a change of other fields and the entry of this one THEN the right one is named', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'first', { video_quality_mode: 'q' });
		await rememberAuditExecutor(guildId, [update], '8', Date.now(), 'second', { name: 'n' });
		await expect(waitForAuditExecutor(logger(), [{ ...update, fields: ['name'] }], { timeout: 0 })).resolves.toBe('8');
	});

	test('GIVEN one moderator who renamed the same channel twice before either log read THEN each log takes one entry', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'first', { name: 'n' });
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'second', { name: 'n' });
		await expect(waitForAuditExecutor(logger(), [update], { timeout: 0 })).resolves.toBe('7');
		await expect(waitForAuditExecutor(logger(), [update], { timeout: 0 })).resolves.toBe('7');
	});

	test('GIVEN two logs reading two entries of the same moderator at once THEN the one that loses the first claims the second', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now() - 100, 'first');
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'second');
		const results = await Promise.all([
			waitForAuditExecutor(logger(), [update], { timeout: 0 }),
			waitForAuditExecutor(logger(), [update], { timeout: 0 })
		]);
		expect(results).toEqual(['7', '7']);
		expect(redis.hashes.get(hashName(update))?.size).toBe(0);
	});

	test('GIVEN keys that are alternatives of one event THEN only one entry is taken, the others stay for their own logs', async () => {
		const created = { action: AuditLogEvent.WebhookCreate, targetId: channelId, group: 'webhooks' };
		const deleted = { action: AuditLogEvent.WebhookDelete, targetId: channelId, group: 'webhooks' };
		await rememberAuditExecutor(guildId, [created], '7', Date.now() - 100, 'first');
		await rememberAuditExecutor(guildId, [deleted], '7', Date.now(), 'second');
		await expect(waitForAuditExecutor(logger(), [created, deleted], { timeout: 0 })).resolves.toBe('7');
		await expect(waitForAuditExecutor(logger(), [created, deleted], { timeout: 0 })).resolves.toBe('7');
	});

	test('GIVEN entries nobody took for more than 30 seconds THEN writing a new one removes them', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now() - 40_000, 'old');
		await rememberAuditExecutor(guildId, [update], '8', Date.now(), 'new');
		expect([...(redis.hashes.get(hashName(update))?.keys() ?? [])]).toEqual(['new']);
	});

	test('GIVEN an entry that changed the same field to another value THEN it is not of this change', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'first', { name: 'x' });
		await expect(waitForAuditExecutor(logger(), [{ ...update, fields: ['name'], values: { name: 'y' } }], { timeout: 0 })).resolves.toBeNull();
		expect(redis.hashes.get(hashName(update))?.has('first')).toBe(true);
	});

	test('GIVEN the entries of two renames of the same channel THEN each log takes the one of its own new name', async () => {
		await rememberAuditExecutor(guildId, [update], '7', Date.now(), 'first', { name: 'x' });
		await rememberAuditExecutor(guildId, [update], '8', Date.now(), 'second', { name: 'y' });
		await expect(waitForAuditExecutor(logger(), [{ ...update, fields: ['name'], values: { name: 'y' } }], { timeout: 0 })).resolves.toBe('8');
	});

	test('GIVEN an executor THEN the line mentions them', async () => {
		await rememberAuditExecutor(guildId, [remove], '7', Date.now(), 'entry');
		const t = vi.fn((name: string, options?: Record<string, unknown>) => `${name} ${String(options?.moderator)}`);
		await expect(getChangedByLine(t as never, logger(), [remove])).resolves.toBe('events/guilds-logs:changedBy <@7>');
	});

	test('GIVEN no executor THEN there is no line', async () => {
		const t = vi.fn();
		await expect(getChangedByLine(t as never, logger(false), [remove])).resolves.toBeNull();
		expect(t).not.toHaveBeenCalled();
	});
});

describe('audit executors when Redis fails', () => {
	let previous: unknown;

	beforeEach(() => {
		previous = (container as any).redis;
	});

	afterEach(() => {
		(container as any).redis = previous;
	});

	test('GIVEN Redis refusing the write THEN remembering does not throw', async () => {
		(container as any).redis = { status: 'ready', eval: async () => Promise.reject(new Error('OOM')) };
		await expect(rememberAuditExecutor(guildId, [update], '7', Date.now(), 'entry')).resolves.toBeUndefined();
	});

	test('GIVEN Redis refusing the read THEN nobody is named', async () => {
		(container as any).redis = { status: 'ready', hgetall: async () => Promise.reject(new Error('timeout')) };
		await expect(waitForAuditExecutor(logger(), [update])).resolves.toBeNull();
	});
});
