import { deleteMemberMessagesSince } from '#lib/moderation/cleanup/members';
import { bulkDeleteChannelMessages } from '#lib/moderation/cleanup/messages';
import { collectMemberMessages } from '#lib/moderation/histories';
import { container } from '@wolfstar/http-framework';

vi.mock('#lib/moderation/histories', () => ({ collectMemberMessages: vi.fn() }));
vi.mock('#lib/moderation/cleanup/messages', () => ({ bulkDeleteChannelMessages: vi.fn() }));

const guild = { id: '1' } as never;
const deleter = { userId: '9', source: { kind: 'honeypot' } } as const;

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(bulkDeleteChannelMessages).mockImplementation(async (_guildId, _channelId, messages) => messages.length);
	vi.mocked(collectMemberMessages).mockResolvedValue([
		{ id: 'a', channelId: '2', createdAt: 100 },
		{ id: 'b', channelId: '3', createdAt: 100 },
		{ id: 'c', channelId: '2', createdAt: 100 }
	] as never);
	Object.assign(container, { logger: { debug: vi.fn(), error: vi.fn() } });
});

test('GIVEN a channel who asked cannot delete in THEN its messages stay and the others go', async () => {
	const deleted = await deleteMemberMessagesSince(guild, '5', 0, deleter, '[Test]', async (channelId) => channelId !== '3');

	expect(deleted).toBe(2);
	expect(bulkDeleteChannelMessages).toHaveBeenCalledTimes(1);
	expect(bulkDeleteChannelMessages).toHaveBeenCalledWith(
		'1',
		'2',
		[expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'c' })],
		deleter
	);
});

test('GIVEN a channel that fails THEN the others are still cleaned', async () => {
	vi.mocked(bulkDeleteChannelMessages).mockRejectedValueOnce(new Error('Missing Permissions'));

	expect(await deleteMemberMessagesSince(guild, '5', 0, deleter, '[Test]')).toBe(1);
	expect(container.logger.error).toHaveBeenCalledOnce();
});
