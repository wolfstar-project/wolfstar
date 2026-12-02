import { readSettings } from '#lib/database';
import { getChangedByLine } from '#lib/moderation/audit/executors';
import { UserListener } from '#root/listeners/guilds/channels/channelDeleteNotify';
import { getLogger } from '#utils/functions';
import type { EmbedBuilder } from '@discordjs/builders';
import { ChannelType, AuditLogEvent } from 'discord-api-types/v10';

vi.mock('#lib/database', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/database')>()),
	readSettings: vi.fn()
}));
vi.mock('#utils/functions', async (importOriginal) => ({
	...(await importOriginal<typeof import('#utils/functions')>()),
	getLogger: vi.fn()
}));
vi.mock('#lib/moderation/audit/executors', () => ({ getChangedByLine: vi.fn() }));
vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolfstar/plugin-i18next')>()),
	fetchT: vi.fn(async () => (key: string) => key)
}));

const guildId = '254360814063058944';
const channelId = '254360814063058945';
const logsChannelId = '254360814063058960';

describe('channelDeleteNotify', () => {
	const send = vi.fn();
	const logger = { send, guild: { id: guildId, iconURL: () => null } };
	const listener = new UserListener(
		{ name: 'channelDeleteNotify', path: '/listeners/channelDeleteNotify.ts', root: '/', store: { name: 'listeners' } } as never,
		{} as never
	);
	const channel = { id: channelId, guildId, name: 'general', type: ChannelType.GuildText, parentId: null, isThread: () => false };

	async function run() {
		await listener.run(channel as never);
		const options = send.mock.calls[0][0] as { makeMessage: () => Promise<EmbedBuilder> };
		return options;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(readSettings).mockResolvedValue({ logsChannelDelete: logsChannelId } as never);
		vi.mocked(getLogger).mockResolvedValue(logger as never);
	});

	test('GIVEN a known executor THEN the log ends with the Changed by line', async () => {
		vi.mocked(getChangedByLine).mockResolvedValue('**Changed by**: <@7>');
		const options = await run();
		const embed = (await options.makeMessage()).toJSON();
		expect(embed.description).toBe('**Changed by**: <@7>');
		expect(getChangedByLine).toHaveBeenCalledWith(expect.any(Function), logger, [{ action: AuditLogEvent.ChannelDelete, targetId: channelId }], {
			since: expect.any(Number)
		});
	});

	test('GIVEN no executor THEN the log is sent without the line', async () => {
		vi.mocked(getChangedByLine).mockResolvedValue(null);
		const options = await run();
		const embed = (await options.makeMessage()).toJSON();
		expect(embed.description).toBeUndefined();
	});

	test('GIVEN a log that is not built yet THEN nobody is waited for', async () => {
		await run();
		expect(getChangedByLine).not.toHaveBeenCalled();
	});
});
