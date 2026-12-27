import { dropGuildCaches, forgetGuild, forgetGuildLogWebhooks } from '#lib/guild-cleanup/forget';
import { readHoneypotNotices, refreshHoneypotNotice } from '#lib/moderation/honeypot/channel';
import { countHoneypotCatch, readHoneypotStats } from '#lib/moderation/honeypot/stats';
import { dispatchShardMessage, onShardMessage } from '#lib/sharder/messages';
import { LockdownManager, LockdownType } from '#lib/structures/managers/LockdownManager';
import type { LockdownData } from '#lib/structures/managers/LockdownManager';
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

describe('what is kept of a guild out of the database', () => {
	const hashes = new Map<string, Map<string, string>>();
	const deleteWebhook = vi.fn(async () => undefined);
	const deleteTask = vi.fn(async (_id: string) => undefined);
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
		const lockdowns = [guildId, otherGuildId].map(createLockdown);
		hashes.set('wolfstar:lockdowns', new Map(lockdowns.map((data) => [LockdownManager.keyOf(data), JSON.stringify(data)])));
		hashes.set('wolfstar:honeypot:catches', new Map([guildId, otherGuildId].map((id) => [id, '3'])));
		hashes.set('wolfstar:honeypot:notices', new Map([guildId, `${guildId}:7`, otherGuildId].map((key) => [key, '7:8:Kick'])));

		Object.assign(container, {
			gatewayClient: { webhooks: { delete: deleteWebhook } },
			tasks: { delete: deleteTask },
			redis: {
				status: 'ready',
				hget: async (key: string, field: string) => hashes.get(key)?.get(field) ?? null,
				hvals: async (key: string) => [...hashes.get(key)!.values()],
				hgetall: async (key: string) => Object.fromEntries(hashes.get(key)!),
				hdel: async (key: string, field: string) => Number(hashes.get(key)!.delete(field))
			}
		});
	});

	test('GIVEN a guild whose data was deleted THEN its jobs and what Redis keeps of it go, and nothing of another guild', async () => {
		await forgetGuild(guildId, { temporaryCaseIds: [2, 5] });

		const lockdown = LockdownManager.keyOf(createLockdown(guildId));
		expect(deleteTask.mock.calls.map(([id]) => id)).toEqual([lockdown, `moderation-${guildId}-2`, `moderation-${guildId}-5`]);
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

		await expect(forgetGuild(guildId, { temporaryCaseIds: [2] })).rejects.toBe(error);
	});

	test('GIVEN the job of a lockdown that cannot be removed THEN it throws, and the next run finds the lockdown again', async () => {
		const error = new Error('Job could not be removed because it is locked');
		const key = LockdownManager.keyOf(createLockdown(guildId));
		deleteTask.mockRejectedValueOnce(error);

		await expect(forgetGuild(guildId, { temporaryCaseIds: [] })).rejects.toBe(error);
		expect(hashes.get('wolfstar:lockdowns')!.has(key)).toBe(true);

		await forgetGuild(guildId, { temporaryCaseIds: [] });
		expect(deleteTask.mock.calls).toEqual([[key], [key]]);
		expect(hashes.get('wolfstar:lockdowns')!.has(key)).toBe(false);
	});

	test('GIVEN no connection to Redis THEN it throws instead of leaving everything there in silence', async () => {
		Object.assign(container.redis, { status: 'reconnecting' });

		await expect(forgetGuild(guildId, { temporaryCaseIds: [2] })).rejects.toThrow('Redis');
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
	});
});
