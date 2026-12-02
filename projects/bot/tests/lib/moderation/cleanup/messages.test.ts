import { bulkDeleteChannelMessages } from '#lib/moderation/cleanup/messages';
import { getLogger } from '#utils/functions';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';

vi.mock('#utils/functions', async (importOriginal) => ({
	...(await importOriginal<typeof import('#utils/functions')>()),
	getLogger: vi.fn()
}));

const guildId = '254360814063058944';
const channelId = '254360814063058945';
const botId = '266624760782258190';

describe('bulkDeleteChannelMessages', () => {
	const prune = { set: vi.fn(), unset: vi.fn() };
	const bulkDelete = vi.fn(async (_channelId: string, ids: string[]) => new Map(ids.map((id) => [id, id])));

	const messages = (count: number) => Array.from({ length: count }, (_, index) => ({ id: String(index + 1) }));

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getLogger).mockResolvedValue({ prune } as never);
		Object.assign(container, { gatewayClient: { messages: { bulkDelete } } });
	});

	test('GIVEN 150 messages THEN who asked is set before each of the two batches', async () => {
		await expect(bulkDeleteChannelMessages(guildId, channelId, messages(150), { userId: '5' })).resolves.toBe(150);
		expect(bulkDelete).toHaveBeenCalledTimes(2);
		expect(prune.set).toHaveBeenCalledTimes(2);
		expect(prune.set).toHaveBeenCalledWith(channelId, { userId: '5' });
	});

	test('GIVEN a source THEN it is in the context', async () => {
		await bulkDeleteChannelMessages(guildId, channelId, messages(2), { userId: botId, source: { kind: 'autopurge' } });
		expect(prune.set).toHaveBeenCalledWith(channelId, { userId: botId, source: { kind: 'autopurge' } });
	});

	test('GIVEN a batch Discord refuses with UnknownMessage THEN its context is unset and the next batch still runs', async () => {
		bulkDelete.mockRejectedValueOnce(
			new DiscordAPIError(
				{ code: RESTJSONErrorCodes.UnknownMessage, message: 'Unknown Message' },
				RESTJSONErrorCodes.UnknownMessage,
				404,
				'POST',
				'/',
				{}
			)
		);
		await expect(bulkDeleteChannelMessages(guildId, channelId, messages(150), { userId: '5' })).resolves.toBe(50);
		expect(prune.unset).toHaveBeenCalledWith(channelId);
		expect(prune.set).toHaveBeenCalledTimes(2);
	});
});
