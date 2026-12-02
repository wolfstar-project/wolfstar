import { hashAuditValue } from '#lib/moderation/audit/fields';
import { readSettings } from '#lib/database';
import { getChangedByLine } from '#lib/moderation/audit/executors';
import { UserListener } from '#root/listeners/guilds/channels/channelUpdateNotify';
import { getLogger } from '#utils/functions';
import type { EmbedBuilder } from '@discordjs/builders';
import { AuditLogEvent, ChannelType } from 'discord-api-types/v10';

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
const channelId = '254360814063058945';

describe('channelUpdateNotify', () => {
	const send = vi.fn();
	const logger = { send, guild: { id: guildId, iconURL: () => null } };
	const listener = Object.create(UserListener.prototype) as UserListener;

	function channel(name: string) {
		return {
			id: channelId,
			guildId,
			name,
			type: ChannelType.GuildVoice,
			parentId: null,
			position: 1,
			bitrate: 64000,
			userLimit: 0,
			isThread: () => false,
			permissionOverwrites: { cache: [] }
		};
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(readSettings).mockResolvedValue({ logsChannelUpdate: '1' } as never);
		vi.mocked(getLogger).mockResolvedValue(logger as never);
	});

	test('GIVEN a rename THEN the log waits only for the entry of the channel, not for one of its overwrites', async () => {
		await listener.run(channel('a') as never, channel('b') as never);
		const options = send.mock.calls[0][0] as { makeMessage: () => Promise<EmbedBuilder> };
		await options.makeMessage();
		expect(getChangedByLine).toHaveBeenCalledWith(
			expect.any(Function),
			logger,
			[{ action: AuditLogEvent.ChannelUpdate, targetId: channelId, fields: ['name'], values: { name: hashAuditValue('b') } }],
			{ since: expect.any(Number) }
		);
	});
});
