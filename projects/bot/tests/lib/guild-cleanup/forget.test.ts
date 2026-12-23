import { forgetGuild } from '#lib/guild-cleanup/forget';
import { onShardMessage } from '#lib/sharder/messages';
import { LockdownManager, LockdownType } from '#lib/structures/managers/LockdownManager';
import type { LockdownData } from '#lib/structures/managers/LockdownManager';
import { container } from '@wolfstar/http-framework';
import { getDefaultGuildSettings } from 'wolfstar-database';
import type { ReadonlyGuildData } from 'wolfstar-database';

const guildId = '254360814063058944';
const otherGuildId = '254360814063058945';

function createLockdown(guild: string): LockdownData {
	return { type: LockdownType.Thread, guildId: guild, userId: '1', channelId: `${guild}1` };
}

describe('forgetGuild', () => {
	const hashes = new Map<string, Map<string, string>>();
	const deleteWebhook = vi.fn(async () => undefined);
	const deleteTask = vi.fn(async (_id: string) => undefined);

	beforeEach(() => {
		vi.clearAllMocks();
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
		await forgetGuild(guildId, { temporaryCaseIds: [2, 5] }, null);

		const lockdown = LockdownManager.keyOf(createLockdown(guildId));
		expect(deleteTask.mock.calls.map(([id]) => id)).toEqual([`moderation-${guildId}-2`, `moderation-${guildId}-5`, lockdown]);
		expect([...hashes.get('wolfstar:lockdowns')!.keys()]).toEqual([LockdownManager.keyOf(createLockdown(otherGuildId))]);
		expect([...hashes.get('wolfstar:honeypot:catches')!.keys()]).toEqual([otherGuildId]);
		expect([...hashes.get('wolfstar:honeypot:notices')!.keys()]).toEqual([otherGuildId]);
	});

	test('GIVEN logs that were sent through webhooks THEN their webhooks and tokens go, even with the setting off by then', async () => {
		hashes.set('wolfstar:logs:webhooks', new Map(['11', '12', '13'].map((channelId) => [channelId, `9${channelId}:token`])));
		const settings = {
			...getDefaultGuildSettings()!,
			id: guildId,
			logsWebhooks: false,
			logsMemberAdd: '11',
			honeypotLogChannel: '12'
		} as ReadonlyGuildData;

		await forgetGuild(guildId, { temporaryCaseIds: [] }, settings);
		expect([...hashes.get('wolfstar:logs:webhooks')!.keys()]).toEqual(['13']);
		expect(deleteWebhook).toHaveBeenCalledTimes(2);
	});

	test('GIVEN a guild whose data was deleted THEN this process drops its settings and what derives from them', async () => {
		const dropped = vi.fn();
		onShardMessage('settingsUpdate', (message) => dropped(message));
		onShardMessage('automodRulesUpdate', (message) => dropped(message));

		await forgetGuild(guildId, { temporaryCaseIds: [] }, null);
		expect(dropped.mock.calls.map(([message]) => message)).toEqual([
			{ type: 'settingsUpdate', guildId },
			{ type: 'automodRulesUpdate', guildId }
		]);
	});
});
