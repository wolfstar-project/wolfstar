import { forgetGuild } from '#lib/guild-cleanup/forget';
import { onShardMessage } from '#lib/sharder/messages';
import { LockdownManager, LockdownType } from '#lib/structures/managers/LockdownManager';
import type { LockdownData } from '#lib/structures/managers/LockdownManager';
import { container } from '@wolfstar/http-framework';

const guildId = '254360814063058944';
const otherGuildId = '254360814063058945';

function createLockdown(guild: string): LockdownData {
	return { type: LockdownType.Thread, guildId: guild, userId: '1', channelId: `${guild}1` };
}

describe('forgetGuild', () => {
	const hashes = new Map<string, Map<string, string>>();
	const deleteTask = vi.fn(async (_id: string) => undefined);

	beforeEach(() => {
		vi.clearAllMocks();
		hashes.clear();
		const lockdowns = [guildId, otherGuildId].map(createLockdown);
		hashes.set('wolfstar:lockdowns', new Map(lockdowns.map((data) => [LockdownManager.keyOf(data), JSON.stringify(data)])));
		hashes.set('wolfstar:honeypot:catches', new Map([guildId, otherGuildId].map((id) => [id, '3'])));
		hashes.set('wolfstar:honeypot:notices', new Map([guildId, `${guildId}:7`, otherGuildId].map((key) => [key, '7:8:Kick'])));

		Object.assign(container, {
			tasks: { delete: deleteTask },
			redis: {
				status: 'ready',
				hvals: async (key: string) => [...hashes.get(key)!.values()],
				hgetall: async (key: string) => Object.fromEntries(hashes.get(key)!),
				hdel: async (key: string, field: string) => Number(hashes.get(key)!.delete(field))
			}
		});
	});

	test('GIVEN a guild whose data was deleted THEN its jobs and what Redis keeps of it go, and nothing of another guild', async () => {
		await forgetGuild(guildId, { temporaryCaseIds: [2, 5] });

		const lockdown = LockdownManager.keyOf(createLockdown(guildId));
		expect(deleteTask.mock.calls.map(([id]) => id)).toEqual([`moderation-${guildId}-2`, `moderation-${guildId}-5`, lockdown]);
		expect([...hashes.get('wolfstar:lockdowns')!.keys()]).toEqual([LockdownManager.keyOf(createLockdown(otherGuildId))]);
		expect([...hashes.get('wolfstar:honeypot:catches')!.keys()]).toEqual([otherGuildId]);
		expect([...hashes.get('wolfstar:honeypot:notices')!.keys()]).toEqual([otherGuildId]);
	});

	test('GIVEN a guild whose data was deleted THEN this process drops its settings and what derives from them', async () => {
		const dropped = vi.fn();
		onShardMessage('settingsUpdate', (message) => dropped(message));
		onShardMessage('automodRulesUpdate', (message) => dropped(message));

		await forgetGuild(guildId, { temporaryCaseIds: [] });
		expect(dropped.mock.calls.map(([message]) => message)).toEqual([
			{ type: 'settingsUpdate', guildId },
			{ type: 'automodRulesUpdate', guildId }
		]);
	});
});
