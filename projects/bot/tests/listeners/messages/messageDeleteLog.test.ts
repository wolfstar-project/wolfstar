import { readSettings } from '#lib/database';
import { takeOwnMessageDelete } from '#lib/moderation/logs/ownDeletes';
import { UserListener } from '#root/listeners/messages/rawMessageDeleteNotify';
import { getLogger } from '#utils/functions';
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
vi.mock('#lib/moderation/logs/ownDeletes', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/moderation/logs/ownDeletes')>()),
	takeOwnMessageDelete: vi.fn()
}));
vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolfstar/plugin-i18next')>()),
	fetchT: vi.fn(async () => (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key))
}));
vi.mock('#lib/moderation/common', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/moderation/common')>()),
	fetchGuildT: vi.fn(async () => (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key))
}));

const guildId = '254360814063058944';
const channelId = '254360814063058945';
const messageId = '254360814063058946';
const botId = '266624760782258190';

describe('the log of a deleted message', () => {
	const listener = Object.create(UserListener.prototype) as UserListener;
	const send = vi.fn();
	const message = {
		id: messageId,
		guildId,
		channelId,
		content: 'hello',
		author: { id: '266624760782258186', bot: false },
		attachments: new Map(),
		embeds: [],
		stickers: new Map()
	};

	async function details() {
		await listener.run(message as never, { id: messageId, channel_id: channelId, guild_id: guildId } as never);
		const options = send.mock.calls[0][0] as { makeMessage: () => Promise<{ components: { components?: { content?: string }[] }[] }> };
		const built = await options.makeMessage();
		return JSON.stringify(built);
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubEnv('CLIENT_ID', botId);
		vi.mocked(readSettings).mockResolvedValue({ ...getDefaultGuildSettings()!, id: guildId, logsMessageDelete: '1' } as ReadonlyGuildData);
		vi.mocked(getLogger).mockResolvedValue({ send } as never);
		Object.assign(container, {
			gatewayClient: {
				guilds: { resolve: async () => ({ id: guildId }) },
				channels: { resolve: async () => ({ id: channelId, guildId, parentId: null, nsfw: false }) }
			}
		});
	});

	afterEach(() => vi.unstubAllEnvs());

	test('GIVEN a deletion the bot marked THEN the log says Deleted by', async () => {
		vi.mocked(takeOwnMessageDelete).mockResolvedValue({ kind: 'autodelete' });
		const text = await details();
		expect(text).toContain('events/messages:logDeletedBy');
		expect(text).toContain(`<@${botId}>`);
		expect(takeOwnMessageDelete).toHaveBeenCalledWith(channelId, messageId);
	});

	test('GIVEN no mark THEN the log does not say who deleted it', async () => {
		vi.mocked(takeOwnMessageDelete).mockResolvedValue(null);
		const text = await details();
		expect(text).not.toContain('events/messages:logDeletedBy');
	});
});
