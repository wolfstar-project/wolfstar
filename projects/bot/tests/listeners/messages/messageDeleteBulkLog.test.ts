import { readSettings } from '#lib/database';
import { UserListener } from '#root/listeners/messages/rawMessageDeleteBulkNotify';
import { getLogger } from '#utils/functions';
import type { EmbedBuilder } from '@discordjs/builders';
import { container } from '@wolfstar/http-framework';
import { getDefaultGuildSettings, type ReadonlyGuildData } from 'wolfstar-database';

vi.mock('#lib/database', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/database')>()),
	readSettings: vi.fn()
}));
vi.mock('#utils/functions', async (importOriginal) => ({
	...(await importOriginal<typeof import('#utils/functions')>()),
	getLogger: vi.fn()
}));
const translate = (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key);
vi.mock('#lib/moderation/common', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/moderation/common')>()),
	fetchGuildT: vi.fn(async () => translate)
}));
vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolfstar/plugin-i18next')>()),
	fetchT: vi.fn(async () => translate)
}));

const guildId = '254360814063058944';
const channelId = '254360814063058945';

describe('the log of a bulk deletion', () => {
	const listener = Object.create(UserListener.prototype) as UserListener;
	const send = vi.fn();
	const prune = { wait: vi.fn(), unset: vi.fn() };

	async function description() {
		await listener.run([], { ids: ['1', '2'], channel_id: channelId, guild_id: guildId } as never);
		const options = send.mock.calls[0][0] as { makeMessage: () => Promise<{ embeds: EmbedBuilder[] }> };
		return (await options.makeMessage()).embeds[0].toJSON().description;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(readSettings).mockResolvedValue({ ...getDefaultGuildSettings()!, id: guildId, logsPrune: '1' } as ReadonlyGuildData);
		vi.mocked(getLogger).mockResolvedValue({ send, prune } as never);
		Object.assign(container, {
			gatewayClient: {
				guilds: { resolve: async () => ({ id: guildId }) },
				channels: { resolve: async () => ({ id: channelId, guildId, parentId: null }) }
			}
		});
	});

	test('GIVEN a bulk deletion the bot kept in Redis THEN the log says who asked, without the context of the process', async () => {
		const store = new Map([
			[`wolfstar:logs:own-bulk:${channelId}:1`, '5|2|autopurge'],
			[`wolfstar:logs:own-bulk:${channelId}:2`, '5|2|autopurge']
		]);
		(container as any).redis = {
			status: 'ready',
			eval: async (_script: string, keyCount: number, ...names: string[]) => {
				const keys = names.slice(0, keyCount);
				if (!keys.every((name) => store.has(name))) return [];
				const values = keys.map((name) => store.get(name)!);
				for (const name of keys) store.delete(name);
				return values;
			}
		};
		const text = await description();
		expect(text).toContain('<@5>');
		expect(text).toContain('events/messages:deleteSourceAutoPurge');
		expect(prune.wait).not.toHaveBeenCalled();
		(container as any).redis = undefined;
	});

	test('GIVEN two bulk deletions of the bot that could be this one THEN nobody is named', async () => {
		(container as any).redis = {
			status: 'ready',
			eval: async (_script: string, keyCount: number) => Array.from({ length: keyCount }, () => 'conflict')
		};
		const text = await description();
		expect(text).toContain('events/messages:messageDeleteBulkUnknown');
		expect(prune.wait).not.toHaveBeenCalled();
		(container as any).redis = undefined;
	});

	test('GIVEN a deletion of a feature of the bot THEN the log says which', async () => {
		prune.wait.mockResolvedValue({ userId: '7', source: { kind: 'autopurge' } });
		const text = await description();
		expect(text).toContain('events/messages:messageDeleteBulkSource');
		expect(text).toContain('events/messages:deleteSourceAutoPurge');
	});

	test('GIVEN a moderator who pruned THEN the log names them and no source', async () => {
		prune.wait.mockResolvedValue({ userId: '5' });
		const text = await description();
		expect(text).toContain('<@5>');
		expect(text).not.toContain('messageDeleteBulkSource');
	});
});
