import { dropGuildCaches, forgetGuild, forgetGuildLogWebhooks } from '#lib/guild-cleanup/forget';
import { readHoneypotNotices, refreshHoneypotNotice } from '#lib/moderation/honeypot/channel';
import { countHoneypotCatch, readHoneypotStats } from '#lib/moderation/honeypot/stats';
import { toModerationRow } from '#lib/moderation/managers/ModerationRecord';
import { dispatchShardMessage, onShardMessage } from '#lib/sharder/messages';
import { LockdownManager, LockdownType } from '#lib/structures/managers/LockdownManager';
import type { LockdownData } from '#lib/structures/managers/LockdownManager';
import { TypeMetadata, TypeVariation } from '#utils/moderationConstants';
import { container } from '@wolfstar/http-framework';
import { getDefaultGuildSettings } from 'wolfstar-database';
import type { ReadonlyGuildData } from 'wolfstar-database';

// The texts of the warning are not what is tested here:
vi.mock('#lib/moderation/common', async (importOriginal) => ({
	...(await importOriginal<object>()),
	fetchGuildT: async () => (key: string) => key
}));

const guildId = '254360814063058944';
const otherGuildId = '254360814063058945';

function createLockdown(guild: string): LockdownData {
	return { type: LockdownType.Thread, guildId: guild, userId: '1', channelId: `${guild}1` };
}

/** The row of a ban of an hour, made half an hour ago. */
function createCase(id: number, metadata: TypeMetadata) {
	return toModerationRow({
		id,
		hash: 'a0000000',
		createdAt: Date.now() - 1_800_000,
		duration: 3_600_000,
		guildId,
		moderatorId: '2',
		userId: '1',
		reason: null,
		type: TypeVariation.Ban,
		metadata
	});
}

describe('what is kept of a guild out of the database', () => {
	const hashes = new Map<string, Map<string, string>>();
	const deleteWebhook = vi.fn(async () => undefined);
	const deleteTask = vi.fn(async (_id: string) => undefined);
	const getTask = vi.fn(async (_id: string): Promise<object | undefined> => undefined);
	const createTask = vi.fn(async (_task: object, _options: { delay: number; customJobOptions: { jobId: string } }) => undefined);
	const isOut = vi.fn(async () => undefined);
	const logError = vi.fn();
	let cases: Array<object>;
	const settings = {
		...getDefaultGuildSettings()!,
		id: guildId,
		logsWebhooks: false,
		logsMemberAdd: '11',
		honeypotLogChannel: '12'
	} as ReadonlyGuildData;

	beforeEach(() => {
		vi.clearAllMocks();
		deleteTask.mockImplementation(async () => undefined);
		hashes.clear();
		cases = [];
		const lockdowns = [guildId, otherGuildId].map(createLockdown);
		hashes.set('wolfstar:lockdowns', new Map(lockdowns.map((data) => [LockdownManager.keyOf(data), JSON.stringify(data)])));
		hashes.set('wolfstar:honeypot:catches', new Map([guildId, otherGuildId].map((id) => [id, '3'])));
		hashes.set('wolfstar:honeypot:notices', new Map([guildId, `${guildId}:7`, otherGuildId].map((key) => [key, '7:8:Kick'])));

		Object.assign(container, {
			gatewayClient: { webhooks: { delete: deleteWebhook } },
			logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: logError },
			tasks: { delete: deleteTask, get: getTask, create: createTask },
			prisma: {
				orm: {
					public: {
						ModerationAction: { where: () => ({ all: async () => cases }) },
						ModerationCaseData: { where: () => ({ all: async () => [] }) }
					}
				}
			},
			redis: {
				status: 'ready',
				hget: async (key: string, field: string) => hashes.get(key)?.get(field) ?? null,
				hvals: async (key: string) => [...hashes.get(key)!.values()],
				hgetall: async (key: string) => Object.fromEntries(hashes.get(key)!),
				hdel: async (key: string, field: string) => Number(hashes.get(key)!.delete(field)),
				hset: async (key: string, field: string, value: string) => void hashes.get(key)!.set(field, value),
				hincrby: async (key: string, field: string, count: number) =>
					void hashes.get(key)!.set(field, String(Number(hashes.get(key)!.get(field) ?? 0) + count))
			}
		});
	});

	test('GIVEN a guild whose data was deleted THEN its jobs and what Redis keeps of it go, and nothing of another guild', async () => {
		await forgetGuild(guildId, { temporaryCaseIds: [2, 5] }, isOut);

		const lockdown = LockdownManager.keyOf(createLockdown(guildId));
		expect([...new Set(deleteTask.mock.calls.flat())]).toEqual([lockdown, `moderation-${guildId}-2`, `moderation-${guildId}-5`]);
		expect([...hashes.get('wolfstar:lockdowns')!.keys()]).toEqual([LockdownManager.keyOf(createLockdown(otherGuildId))]);
		expect([...hashes.get('wolfstar:honeypot:catches')!.keys()]).toEqual([otherGuildId]);
		expect([...hashes.get('wolfstar:honeypot:notices')!.keys()]).toEqual([otherGuildId]);
	});

	test('GIVEN logs that were sent through webhooks THEN their webhooks and tokens go, even with the setting off by then', async () => {
		hashes.set('wolfstar:logs:webhooks', new Map(['11', '12', '13'].map((channelId) => [channelId, `9${channelId}:token`])));

		await forgetGuildLogWebhooks(guildId, settings);
		expect([...hashes.get('wolfstar:logs:webhooks')!.keys()]).toEqual(['13']);
		expect(deleteWebhook).toHaveBeenCalledTimes(2);
	});

	test('GIVEN a token Redis does not remove THEN it throws, without the token', async () => {
		hashes.set('wolfstar:logs:webhooks', new Map([['11', '911:secret']]));
		vi.spyOn(container.redis, 'hdel').mockRejectedValue(new Error('READONLY'));

		const error = await forgetGuildLogWebhooks(guildId, settings).catch((error_: Error) => error_);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain('11');
		expect((error as Error).message).not.toContain('secret');
	});

	test('GIVEN a job that cannot be removed THEN it throws', async () => {
		const error = new Error('Job could not be removed because it is locked');
		deleteTask.mockImplementation(async (id) => (id.startsWith('moderation-') ? Promise.reject(error) : undefined));

		await expect(forgetGuild(guildId, { temporaryCaseIds: [2] }, isOut)).rejects.toBe(error);
	});

	test('GIVEN the job of a lockdown that cannot be removed THEN it throws, and the next run finds the lockdown again', async () => {
		const error = new Error('Job could not be removed because it is locked');
		const key = LockdownManager.keyOf(createLockdown(guildId));
		deleteTask.mockRejectedValueOnce(error);

		await expect(forgetGuild(guildId, { temporaryCaseIds: [] }, isOut)).rejects.toBe(error);
		expect(hashes.get('wolfstar:lockdowns')!.has(key)).toBe(true);

		await forgetGuild(guildId, { temporaryCaseIds: [] }, isOut);
		expect(new Set(deleteTask.mock.calls.flat())).toEqual(new Set([key]));
		expect(hashes.get('wolfstar:lockdowns')!.has(key)).toBe(false);
	});

	test('GIVEN the bot is back once everything went THEN all of it is put back, with the time that was left', async () => {
		const before = structuredClone(hashes);
		const lockdown = LockdownManager.keyOf(createLockdown(guildId));
		getTask.mockResolvedValueOnce({ timestamp: Date.now() - 60_000, opts: { delay: 3_600_000 } });
		cases = [createCase(2, TypeMetadata.Temporary), createCase(5, TypeMetadata.Temporary | TypeMetadata.Completed)];
		const error = new Error('The bot is in the guild.');
		isOut.mockImplementationOnce(async () => {
			expect(hashes.get('wolfstar:honeypot:catches')!.has(guildId)).toBe(false);
			throw error;
		});

		await expect(forgetGuild(guildId, { temporaryCaseIds: [2, 5] }, isOut)).rejects.toBe(error);
		for (const [key, values] of before) {
			expect(new Map([...hashes.get(key)!].sort())).toEqual(new Map([...values].sort()));
		}
		const delays = new Map(createTask.mock.calls.map(([, { delay, customJobOptions }]) => [customJobOptions.jobId, delay / 60_000]));
		expect([...delays.keys()].sort()).toEqual([lockdown, `moderation-${guildId}-2`].sort());
		expect(delays.get(lockdown)).toBeCloseTo(59, 1);
		expect(delays.get(`moderation-${guildId}-2`)).toBeCloseTo(30, 1);
	});

	test('GIVEN a lockdown with no end THEN it is put back with none', async () => {
		isOut.mockRejectedValueOnce(new Error('The bot is in the guild.'));

		await expect(forgetGuild(guildId, { temporaryCaseIds: [] }, isOut)).rejects.toThrow('The bot is in the guild.');
		expect(hashes.get('wolfstar:lockdowns')!.has(LockdownManager.keyOf(createLockdown(guildId)))).toBe(true);
		expect(createTask).not.toHaveBeenCalled();
	});

	test('GIVEN a part that cannot be put back THEN the others are, and the error that stopped the deletion is thrown', async () => {
		const error = new Error('The bot is in the guild.');
		isOut.mockRejectedValueOnce(error);
		vi.spyOn(container.redis, 'hincrby').mockRejectedValueOnce(new Error('READONLY'));

		await expect(forgetGuild(guildId, { temporaryCaseIds: [] }, isOut)).rejects.toBe(error);
		expect(hashes.get('wolfstar:lockdowns')!.size).toBe(2);
		expect(hashes.get('wolfstar:honeypot:notices')!.size).toBe(3);
		expect(logError).toHaveBeenCalledOnce();
	});

	test.each([
		['the lockdown whose job is already gone', 'wolfstar:lockdowns', 0],
		['the second warning', 'wolfstar:honeypot:notices', 1]
	])('GIVEN Redis fails on %s THEN what went before it is put back', async (_, hash, successes) => {
		const before = structuredClone(hashes);
		const { hdel } = container.redis;
		const error = new Error('READONLY');
		let left = successes;
		vi.spyOn(container.redis, 'hdel').mockImplementation((async (key: string, field: string) => {
			if (key === hash && left-- === 0) {
				throw error;
			}
			return hdel.call(container.redis, key, field);
		}) as never);
		getTask.mockResolvedValueOnce({ timestamp: Date.now(), opts: { delay: 3_600_000 } });

		await expect(forgetGuild(guildId, { temporaryCaseIds: [] }, isOut)).rejects.toBe(error);
		for (const [key, values] of before) {
			expect(new Map([...hashes.get(key)!].sort())).toEqual(new Map([...values].sort()));
		}
		expect(createTask.mock.calls.map(([, { customJobOptions }]) => customJobOptions.jobId)).toEqual([
			LockdownManager.keyOf(createLockdown(guildId))
		]);
	});

	test('GIVEN the cleanup takes a while THEN a lockdown that is put back still ends when it had to', async () => {
		vi.useFakeTimers();
		try {
			getTask.mockResolvedValueOnce({ timestamp: Date.now(), opts: { delay: 600_000 } });
			isOut.mockImplementationOnce(async () => {
				vi.advanceTimersByTime(240_000);
				throw new Error('The bot is in the guild.');
			});

			await expect(forgetGuild(guildId, { temporaryCaseIds: [] }, isOut)).rejects.toThrow('The bot is in the guild.');
			expect(createTask.mock.calls.map(([, { delay }]) => delay)).toEqual([360_000]);
		} finally {
			vi.useRealTimers();
		}
	});

	test('GIVEN no connection to Redis THEN it throws instead of leaving everything there in silence', async () => {
		Object.assign(container.redis, { status: 'reconnecting' });

		await expect(forgetGuild(guildId, { temporaryCaseIds: [2] }, isOut)).rejects.toThrow('Redis');
		await expect(forgetGuildLogWebhooks(guildId, settings)).rejects.toThrow('Redis');
		expect(deleteTask).not.toHaveBeenCalled();
	});

	test('GIVEN a guild whose data was deleted THEN this process drops its settings and what derives from them', () => {
		const dropped = vi.fn();
		onShardMessage('settingsUpdate', (message) => dropped(message));
		onShardMessage('automodRulesUpdate', (message) => dropped(message));

		dropGuildCaches(guildId);
		expect(dropped.mock.calls.map(([message]) => message)).toEqual([
			{ type: 'settingsUpdate', guildId },
			{ type: 'automodRulesUpdate', guildId }
		]);
	});

	test('GIVEN another process deleted the data THEN this one forgets the honeypot it remembered without Redis', async () => {
		const createMessage = vi.fn(async () => ({ id: '20' }));
		Object.assign(container.redis, { status: 'reconnecting' });
		Object.assign(container.gatewayClient, { api: { channels: { createMessage } } });
		for (const id of [guildId, otherGuildId]) {
			await countHoneypotCatch(id);
			await refreshHoneypotNotice(id, '7', { warning: true, action: 'Kick' });
			await refreshHoneypotNotice(id, '9', { warning: true, action: 'Kick', independent: true });
		}

		dispatchShardMessage({ type: 'guildDataDeleted', guildId });
		expect(await readHoneypotStats(guildId)).toEqual({ total: 0, recent: 0 });
		expect(await readHoneypotStats(otherGuildId)).toEqual({ total: 1, recent: 1 });
		expect([...(await readHoneypotNotices()).keys()]).toEqual([otherGuildId, `${otherGuildId}:9`]);

		// Which guilds were deleted is not known when their messages were missed:
		dispatchShardMessage({ type: 'workerMessagesMissed' });
		expect(await readHoneypotStats(otherGuildId)).toEqual({ total: 0, recent: 0 });
		expect((await readHoneypotNotices()).size).toBe(0);
	});
});
