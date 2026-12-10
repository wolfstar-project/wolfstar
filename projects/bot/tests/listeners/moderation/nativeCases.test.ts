import { readSettings } from '#lib/database';
import { ModerationActions } from '#lib/moderation';
import { createGuildMember, createUser, guild } from '#mocks/MockInstances';
import { UserListener as BanAddListener } from '#root/listeners/guilds/bans/guildBanAdd';
import { UserListener as BanRemoveListener } from '#root/listeners/guilds/bans/guildBanRemove';
import { UserListener as TimeoutListener } from '#root/listeners/guilds/members/guildMemberUpdateTimeoutNotify';
import { getLogger, getModeration } from '#utils/functions';
import { TypeMetadata, TypeVariation } from '#utils/moderationConstants';
import { getDefaultGuildSettings, type ReadonlyGuildData } from 'wolfstar-database';

vi.mock('#lib/database', async (original) => ({ ...(await original<typeof import('#lib/database')>()), readSettings: vi.fn() }));
vi.mock('#lib/moderation', async (original) => ({
	...(await original<typeof import('#lib/moderation')>()),
	ModerationActions: { timeout: { completeLastModerationEntryFromUser: vi.fn() } }
}));
vi.mock('#lib/moderation/common/roles', async (original) => ({
	...(await original<typeof import('#lib/moderation/common/roles')>()),
	fetchCaseMemberRoleIds: vi.fn(async () => null)
}));
vi.mock('#utils/functions', async (original) => ({
	...(await original<typeof import('#utils/functions')>()),
	getLogger: vi.fn(),
	getModeration: vi.fn()
}));

const moderatorId = '266624760782258201';
const create = vi.fn((data: object) => data);
const insert = vi.fn();

// The listeners are run directly, so they are given the least a piece is built with:
function listener<Piece extends object>(Piece_: new (context: never, options: never) => Piece): Piece {
	return new Piece_({ name: 'native', path: '/listeners/native.ts', root: '/', store: { name: 'listeners' } } as never, {} as never);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(readSettings).mockResolvedValue({
		...getDefaultGuildSettings()!,
		id: guild.id,
		moderationTrackBans: true,
		moderationTrackTimeouts: true
	} as ReadonlyGuildData);
	vi.mocked(getModeration).mockResolvedValue({
		waitLock: vi.fn(),
		hasSimilarEntryBeenCreated: vi.fn(async () => false),
		create,
		insert
	} as never);
});

describe('the cases recorded from actions made by hand in Discord', () => {
	const user = createUser({ id: '254360814063058945' });

	test('GIVEN a ban made in Discord WHEN it is recorded THEN the case is marked as native, with the moderator of the audit log', async () => {
		const wait = vi.fn(async () => ({ userId: moderatorId, reason: 'spam' }));
		vi.mocked(getLogger).mockResolvedValue({ ban: { wait } } as never);

		await listener(BanAddListener).run({ guild, user } as never);

		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({ type: TypeVariation.Ban, metadata: TypeMetadata.Native, moderator: moderatorId, reason: 'spam' })
		);
		expect(insert).toHaveBeenCalledTimes(1);
	});

	test('GIVEN an unban made in Discord WHEN it is recorded THEN the case is an undo and is marked as native', async () => {
		const wait = vi.fn(async () => ({ userId: moderatorId, reason: null }));
		vi.mocked(getLogger).mockResolvedValue({ unban: { wait } } as never);

		await listener(BanRemoveListener).run({ guild, user } as never);

		expect(create).toHaveBeenCalledWith(expect.objectContaining({ type: TypeVariation.Ban, metadata: TypeMetadata.Undo | TypeMetadata.Native }));
	});

	test('GIVEN a timeout given in Discord WHEN it is recorded THEN the case is temporary and marked as native', async () => {
		const wait = vi.fn(async () => ({ userId: moderatorId, reason: 'cool down' }));
		const isSet = vi.fn(() => false);
		vi.mocked(getLogger).mockResolvedValue({ timeout: { wait, isSet } } as never);
		// The members are cached by user, so the state before the change is a stand-in:
		const previous = { communicationDisabledUntilTimestamp: null } as never;
		const next = createGuildMember({ communication_disabled_until: new Date(Date.now() + 60_000).toISOString() });

		await listener(TimeoutListener).run(previous, next);

		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({ type: TypeVariation.Timeout, metadata: TypeMetadata.Temporary | TypeMetadata.Native })
		);
		expect(ModerationActions.timeout.completeLastModerationEntryFromUser).toHaveBeenCalledTimes(1);
	});

	test('GIVEN a timeout taken away in Discord WHEN it is recorded THEN the case is an undo and is marked as native', async () => {
		const wait = vi.fn(async () => ({ userId: moderatorId, reason: null }));
		const isSet = vi.fn(() => false);
		vi.mocked(getLogger).mockResolvedValue({ timeout: { wait, isSet } } as never);
		const previous = { communicationDisabledUntilTimestamp: Date.now() + 60_000 } as never;
		const next = createGuildMember({ communication_disabled_until: null });

		await listener(TimeoutListener).run(previous, next);

		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({ type: TypeVariation.Timeout, metadata: TypeMetadata.Undo | TypeMetadata.Native })
		);
	});
});
