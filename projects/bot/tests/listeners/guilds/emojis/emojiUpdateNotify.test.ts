import { hashAuditValue } from '#lib/moderation/audit/fields';
import { readSettings } from '#lib/database';
import { getChangedByLine } from '#lib/moderation/audit/executors';
import { UserListener } from '#root/listeners/guilds/emojis/emojiUpdateNotify';
import { getLogger } from '#utils/functions';
import type { EmbedBuilder } from '@discordjs/builders';
import { AuditLogEvent } from 'discord-api-types/v10';

vi.mock('#lib/database', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/database')>()),
	readSettings: vi.fn()
}));
vi.mock('#utils/functions', async (importOriginal) => ({
	...(await importOriginal<typeof import('#utils/functions')>()),
	getLogger: vi.fn()
}));
vi.mock('#lib/moderation/audit/executors', () => ({ getChangedByLine: vi.fn(async () => null) }));
vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolfstar/plugin-i18next')>()),
	fetchT: vi.fn(async () => (key: string) => key)
}));

const guildId = '254360814063058944';
const emojiId = '254360814063058947';

describe('emojiUpdateNotify', () => {
	const send = vi.fn();
	const logger = { send, guild: { id: guildId, iconURL: () => null } };
	const listener = Object.create(UserListener.prototype) as UserListener;

	function emoji(roleIds: string[]) {
		return {
			id: emojiId,
			guildId,
			name: 'wave',
			roleIds,
			animated: false,
			available: true,
			managed: false,
			requiresColons: true,
			imageURL: () => 'https://cdn.discordapp.com/emojis/1.png'
		};
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(readSettings).mockResolvedValue({ logsEmojiUpdate: '1' } as never);
		vi.mocked(getLogger).mockResolvedValue(logger as never);
	});

	test('GIVEN the roles of an emoji that changed THEN its log waits for an entry that changed its roles', async () => {
		await listener.run(emoji(['1']) as never, emoji(['1', '2']) as never);
		const options = send.mock.calls[0][0] as { makeMessage: () => Promise<EmbedBuilder> };
		await options.makeMessage();
		expect(getChangedByLine).toHaveBeenCalledWith(
			expect.any(Function),
			logger,
			[{ action: AuditLogEvent.EmojiUpdate, targetId: emojiId, fields: ['roles'], values: { roles: hashAuditValue(['1', '2']) } }],
			{ since: expect.any(Number) }
		);
	});
});
