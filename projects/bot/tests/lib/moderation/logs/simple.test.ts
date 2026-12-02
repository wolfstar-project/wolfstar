import { readSettings } from '#lib/database/settings/functions';
import { getChangedByLine } from '#lib/moderation/audit/executors';
import { sendSimpleLog } from '#lib/moderation/logs/simple';
import { getLogger } from '#utils/functions';
import type { EmbedBuilder } from '@discordjs/builders';
import { AuditLogEvent } from 'discord-api-types/v10';

vi.mock('#lib/database/settings/functions', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/database/settings/functions')>()),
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
const logsChannelId = '254360814063058960';
const keys = [{ action: AuditLogEvent.StickerDelete, targetId: '3' }];

describe('sendSimpleLog', () => {
	const send = vi.fn();
	const logger = { send, guild: { id: guildId, iconURL: () => null } };

	async function built() {
		const options = send.mock.calls[0][0] as { makeMessage: () => Promise<EmbedBuilder | null> };
		return options.makeMessage();
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(readSettings).mockResolvedValue({ logsExpressions: logsChannelId } as never);
		vi.mocked(getLogger).mockResolvedValue(logger as never);
	});

	test('GIVEN keys and a known executor THEN the line comes after the others', async () => {
		vi.mocked(getChangedByLine).mockResolvedValue('**Changed by**: <@7>');
		await sendSimpleLog(guildId, 'logsExpressions', () => ({ color: 0, author: 'a', lines: ['first'], footer: 'f' }), { changedBy: keys });
		const embed = (await built())!.toJSON();
		expect(embed.description).toBe('first\n**Changed by**: <@7>');
		expect(getChangedByLine).toHaveBeenCalledWith(expect.any(Function), logger, keys, { since: expect.any(Number) });
	});

	test('GIVEN keys and no executor THEN the lines stay as they are', async () => {
		vi.mocked(getChangedByLine).mockResolvedValue(null);
		await sendSimpleLog(guildId, 'logsExpressions', () => ({ color: 0, author: 'a', lines: [], footer: 'f' }), { changedBy: keys });
		expect((await built())!.toJSON().description).toBeUndefined();
	});

	test('GIVEN no keys THEN nobody is waited for', async () => {
		await sendSimpleLog(guildId, 'logsExpressions', () => ({ color: 0, author: 'a', lines: ['first'], footer: 'f' }));
		expect((await built())!.toJSON().description).toBe('first');
		expect(getChangedByLine).not.toHaveBeenCalled();
	});

	test('GIVEN a build that answers null THEN nobody is waited for and nothing is sent', async () => {
		await sendSimpleLog(guildId, 'logsExpressions', () => null, { changedBy: keys });
		await expect(built()).resolves.toBeNull();
		expect(getChangedByLine).not.toHaveBeenCalled();
	});
});
