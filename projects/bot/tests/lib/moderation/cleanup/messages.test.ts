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
	const prune = { set: vi.fn(), unset: vi.fn(), isSet: vi.fn(() => false) };
	const remove = vi.fn(async () => undefined);
	const store = new Map<string, string>();
	const bulkDelete = vi.fn(async (_channelId: string, ids: string[]) => new Map(ids.map((id) => [id, id])));

	const messages = (count: number) => Array.from({ length: count }, (_, index) => ({ id: String(index + 1) }));

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getLogger).mockResolvedValue({ prune } as never);
		prune.isSet.mockReturnValue(false);
		store.clear();
		Object.assign(container, {
			gatewayClient: { messages: { bulkDelete, delete: remove } },
			redis: {
				status: 'ready',
				set: async (key: string, value: string) => void store.set(key, value),
				del: async (key: string) => Number(store.delete(key)),
				mget: async (...keys: string[]) => keys.map((key) => store.get(key) ?? null),
				eval: async (script: string, keyCount: number, ...args: string[]) => {
					if (!script.includes('EXISTS')) return 0;
					const keys = args.slice(0, keyCount);
					const [value, conflict] = args.slice(keyCount);
					const clash = keys.some((key) => store.has(key));
					for (const key of keys) store.set(key, clash ? conflict : value);
					return clash ? 1 : 0;
				},
				pipeline: () => {
					const queued: (() => void)[] = [];
					const pipeline = {
						set: (key: string, value: string) => {
							queued.push(() => void store.set(key, value));
							return pipeline;
						},
						del: (key: string) => {
							queued.push(() => void store.delete(key));
							return pipeline;
						},
						exec: async () => {
							for (const run of queued) run();
							return [];
						}
					};
					return pipeline;
				}
			}
		});
	});

	test('GIVEN 150 messages THEN who asked is set before each of the two batches', async () => {
		(container as any).redis.status = 'end';
		await expect(bulkDeleteChannelMessages(guildId, channelId, messages(150), { userId: '5' })).resolves.toBe(150);
		expect(bulkDelete).toHaveBeenCalledTimes(2);
		expect(prune.set).toHaveBeenCalledTimes(2);
		expect(prune.set).toHaveBeenCalledWith(channelId, { userId: '5' });
	});

	test('GIVEN a source THEN it is in the context', async () => {
		(container as any).redis.status = 'end';
		await bulkDeleteChannelMessages(guildId, channelId, messages(2), { userId: botId, source: { kind: 'autopurge' } });
		expect(prune.set).toHaveBeenCalledWith(channelId, { userId: botId, source: { kind: 'autopurge' } });
	});

	test('GIVEN a batch Discord refuses with UnknownMessage THEN its context is unset and the next batch still runs', async () => {
		(container as any).redis.status = 'end';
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
	test('GIVEN 101 messages THEN the last one is deleted alone, marked, and no prune context is left for it', async () => {
		await expect(bulkDeleteChannelMessages(guildId, channelId, messages(101), { userId: '5' })).resolves.toBe(101);
		expect(bulkDelete).toHaveBeenCalledOnce();
		expect(remove).toHaveBeenCalledWith(channelId, '101', undefined);
		expect(store.get(`wolfstar:logs:own-delete:${channelId}:101`)).toBe('prune:5');
		// Only the batch of a hundred is a bulk deletion, kept under its lowest message:
		expect(store.get(`wolfstar:logs:own-bulk:${channelId}:1`)).toBe('5|');
		expect(store.has(`wolfstar:logs:own-bulk:${channelId}:101`)).toBe(false);
	});

	test('GIVEN a message of the bot alone THEN it is marked with the feature that deleted it', async () => {
		await bulkDeleteChannelMessages(guildId, channelId, messages(1), { userId: botId, source: { kind: 'autopurge' } });
		expect(store.get(`wolfstar:logs:own-delete:${channelId}:1`)).toBe('autopurge');
		expect(prune.set).not.toHaveBeenCalled();
	});

	test('GIVEN the context of a batch its log did not take yet THEN the next batch waits for it', async () => {
		(container as any).redis.status = 'end';
		const order: string[] = [];
		prune.set.mockImplementation(() => void order.push('set'));
		bulkDelete.mockImplementation(async (_channelId: string, ids: string[]) => {
			order.push('delete');
			return new Map(ids.map((id) => [id, id]));
		});
		let checks = 0;
		prune.isSet.mockImplementation(() => {
			order.push('check');
			return ++checks < 3;
		});
		await bulkDeleteChannelMessages(guildId, channelId, messages(150), { userId: '5' });
		expect(order).toEqual(['set', 'delete', 'check', 'check', 'check', 'set', 'delete']);
	});

	test('GIVEN a context nobody takes THEN the next batch goes on after 2 seconds', async () => {
		(container as any).redis.status = 'end';
		vi.useFakeTimers();
		prune.isSet.mockReturnValue(true);
		const promise = bulkDeleteChannelMessages(guildId, channelId, messages(150), { userId: '5' });
		await vi.advanceTimersByTimeAsync(2_100);
		await expect(promise).resolves.toBe(150);
		vi.useRealTimers();
	});

	test('GIVEN Redis THEN who asked is kept for every batch under its lowest message, for whichever process logs it', async () => {
		await expect(bulkDeleteChannelMessages(guildId, channelId, messages(150), { userId: '5' })).resolves.toBe(150);
		expect(store.get(`wolfstar:logs:own-bulk:${channelId}:1`)).toBe('5|');
		expect(store.get(`wolfstar:logs:own-bulk:${channelId}:101`)).toBe('5|');
		expect(prune.set).not.toHaveBeenCalled();
	});

	test('GIVEN Redis and a feature of the bot THEN its source is kept with it', async () => {
		await bulkDeleteChannelMessages(guildId, channelId, messages(2), { userId: botId, source: { kind: 'autopurge' } });
		expect(store.get(`wolfstar:logs:own-bulk:${channelId}:1`)).toBe(`${botId}|autopurge`);
	});
});
