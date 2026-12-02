import { fetchUserReportEnabled } from '#lib/database';
import { UserModerationMessageListener } from '#root/listeners/moderation/messages/guildUserMessageCapitalsHandler';
import { container } from '@wolfstar/http-framework';

vi.mock('#lib/database', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/database')>()),
	fetchUserReportEnabled: vi.fn(async () => true)
}));

const channelId = '254360814063058945';
const messageId = '254360814063058946';
const markKey = `wolfstar:logs:own-delete:${channelId}:${messageId}`;

describe('the deletion of a message the auto-moderation caught', () => {
	const listener = Object.create(UserModerationMessageListener.prototype) as {
		deleteInfringingMessage(message: unknown, t: unknown, value: unknown, rule?: { id: string }): Promise<unknown>;
	};
	const store = new Map<string, string>();
	const original = container.redis;

	beforeEach(() => {
		store.clear();
		vi.mocked(fetchUserReportEnabled).mockResolvedValue(true);
		container.redis = {
			status: 'ready',
			set: async (key: string, value: string) => void store.set(key, value),
			del: async (key: string) => Number(store.delete(key))
		} as never;
	});

	afterAll(() => {
		container.redis = original;
	});

	test('GIVEN a member whose direct messages are closed THEN the mark of the deletion that worked stays', async () => {
		const message = {
			id: messageId,
			channelId,
			content: 'A MESSAGE THAT IS LONGER THAN TWENTY FIVE CHARACTERS',
			editedTimestamp: null,
			delete: vi.fn(async () => undefined),
			author: { id: '266624760782258186', send: vi.fn(async () => Promise.reject(new Error('Cannot send messages to this user'))) }
		};

		await expect(listener.deleteInfringingMessage(message, (key: string) => key, 1, { id: 'rule' })).rejects.toThrow(
			'Cannot send messages to this user'
		);
		await vi.waitFor(() => expect(message.delete).toHaveBeenCalled());
		expect(store.get(markKey)).toBe('automod:rule');
	});
});
