import { ModerationActions } from '#lib/moderation/actions/index';
import { kickVerificationMember, letInVerificationMember } from '#lib/verification/admit';
import { getVerificationTimeLimitTaskId } from '#lib/verification/jobs';
import { sendVerificationLog } from '#lib/verification/log';
import { getMissingVerificationPermissions, getVerificationRoleProblem, getVerificationTargetProblem } from '#lib/verification/permissions';
import { runVerificationTimeLimit } from '#lib/verification/timeLimits';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { addRow, state, table } from './database';
import {
	createConfig,
	createMember,
	createRow,
	createStage,
	flag,
	guild,
	guildId,
	logChannel,
	minute,
	moderatorId,
	pendingRole,
	userId,
	verifiedRole
} from './fixtures';
import type { MemberState } from './fixtures';

vi.mock('wolfstar-database', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import('./database')).databaseMock
}));
vi.mock('#lib/verification/store', async () => (await import('./database')).storeMock);
vi.mock('#lib/moderation/actions/index', () => ({ ModerationActions: { kick: { apply: vi.fn() } } }));
vi.mock('#lib/moderation/common', () => ({ fetchGuildT: vi.fn(async () => (key: string) => key) }));
vi.mock('#lib/database', () => ({ fetchUserReportEnabled: vi.fn(async () => true) }));
vi.mock('#utils/functions', () => ({ getModeration: vi.fn(async () => ({ createLock: () => () => undefined })) }));
vi.mock('#lib/verification/permissions', () => ({
	getMissingVerificationPermissions: vi.fn(async () => []),
	getVerificationRoleProblem: vi.fn(async () => null),
	getVerificationTargetProblem: vi.fn(async () => null)
}));
vi.mock('#lib/verification/log', async (importOriginal) => ({
	...(await importOriginal<object>()),
	sendVerificationLog: vi.fn()
}));

const stageRole = '310';
const deleteTask = vi.fn(async (..._args: Array<unknown>) => undefined);
let member: MemberState | null;

const letIn = () => letInVerificationMember(guildId, userId, moderatorId);
const origin = (memberRowId: string | null, requestedAt = Date.now()) => ({ memberRowId, requestedAt });

beforeEach(() => {
	vi.clearAllMocks();
	table.clear();
	state.config = createConfig([createStage('1', { audience: 'Flagged', challenge: 'Trust', failureAction: 'Kick' })]);
	member = {
		roleIds: [pendingRole],
		joinedAt: Date.now() - 12 * minute,
		completedOnboarding: false,
		bot: false,
		refuse: {},
		refusal: () => new DiscordAPIError({ code: 50_013, message: 'Missing Permissions' }, 50_013, 403, 'PUT', 'https://discord.com', {})
	};
	vi.mocked(ModerationActions.kick.apply)
		.mockReset()
		.mockResolvedValue({ id: 42 } as never);
	Object.assign(container, {
		prisma: { orm: {} },
		redis: undefined,
		tasks: { create: vi.fn(async () => undefined), delete: deleteTask },
		logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
		gatewayClient: {
			guilds: { resolve: vi.fn(async () => guild) },
			members: {
				fetch: vi.fn(async () => {
					if (member === null) {
						throw new DiscordAPIError({ code: 10_007, message: 'Unknown Member' }, 10_007, 404, 'GET', 'https://discord.com', {});
					}
					return createMember(member);
				})
			},
			users: { fetch: vi.fn(async () => ({ id: userId, toJSON: () => ({ id: userId }) })) }
		}
	});
});

describe('letInVerificationMember', () => {
	test('GIVEN a flagged member THEN they get the verified role for the pending one, and their time limit does nothing', async () => {
		const row = addRow(createRow({ flag }));

		expect(await letIn()).toEqual({ ok: true, value: { changed: true } });
		expect(member!.roleIds).toEqual([verifiedRole]);
		expect(table.get(row.id)).toMatchObject({ status: 'Verified', resolution: 'Moderator', moderatorId });
		expect(deleteTask).toHaveBeenCalledWith(getVerificationTimeLimitTaskId(row.id, row.expiresAt!));
		expect(sendVerificationLog).toHaveBeenCalledWith(guild, logChannel, expect.anything(), { kind: 'VerifiedByModerator', moderatorId });

		expect(await runVerificationTimeLimit(row.id, row.expiresAt!)).toBe('Done');
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
	});

	test('GIVEN a member with two stages left THEN they get the role of both, and the button asks them nothing more', async () => {
		state.config = createConfig([
			createStage('1', { roleId: stageRole }),
			createStage('2', { roleId: '311' }),
			createStage('3', { roleId: '312' })
		]);
		member!.roleIds = [];
		const row = addRow(createRow({ stageId: '2', passedStages: ['1'] }));

		expect(await letIn()).toEqual({ ok: true, value: { changed: true } });
		expect(member!.roleIds).toEqual(['311', '312']);
		expect(table.get(row.id)).toMatchObject({ status: 'Verified', passedStages: ['1', '2', '3'] });
	});

	test('GIVEN a member who never waited THEN they are let in too, with a row in the name of the moderator', async () => {
		member!.roleIds = [];

		expect(await letIn()).toEqual({ ok: true, value: { changed: true } });
		expect(member!.roleIds).toEqual([verifiedRole]);
		expect([...table.values()]).toMatchObject([{ status: 'Verified', resolution: 'Moderator', moderatorId, flag: null }]);
	});

	test('GIVEN a member who is in already THEN nothing changes, and nothing is logged', async () => {
		addRow(createRow({ flag, status: 'Verified', resolution: 'Stages', passedStages: ['1'] }));
		member!.roleIds = [verifiedRole];

		expect(await letIn()).toEqual({ ok: true, value: { changed: false } });
		expect(table.size).toBe(1);
		expect(sendVerificationLog).not.toHaveBeenCalled();
	});

	test('GIVEN the module off THEN a moderator still lets a member in', async () => {
		state.config = createConfig([...state.config.stages], { verificationEnabled: false });
		const row = addRow(createRow({ flag }));

		expect(await letIn()).toMatchObject({ ok: true });
		expect(table.get(row.id)!.status).toBe('Verified');
	});

	test.each([
		['the verified role cannot be given', { add: verifiedRole }],
		['the pending role cannot be taken', { remove: pendingRole }]
	])('GIVEN %s THEN the member keeps the pending role alone, and still waits', async (_, refuse) => {
		const row = addRow(createRow({ flag }));
		member!.refuse = refuse;

		expect(await letIn()).toMatchObject({ ok: false, error: { code: 'Refused' } });
		expect(member!.roleIds).toEqual([pendingRole]);
		expect(table.get(row.id)!.status).toBe('Waiting');
	});

	test('GIVEN the same role is pending and verified THEN nobody is let in by it', async () => {
		state.config = createConfig([...state.config.stages], { verificationVerifiedRole: pendingRole });
		const row = addRow(createRow({ flag }));

		expect(await letIn()).toMatchObject({ ok: false, error: { code: 'RoleNotManageable' } });
		expect(table.get(row.id)!.status).toBe('Waiting');
	});

	test('GIVEN a stage whose role was deleted THEN the member is let in without it', async () => {
		state.config = createConfig([createStage('1', { roleId: stageRole })]);
		member!.roleIds = [];
		const row = addRow(createRow());
		vi.mocked(getVerificationRoleProblem).mockImplementation(async (_guildId, roleId) => (roleId === stageRole ? 'unknown' : null));

		expect(await letIn()).toEqual({ ok: true, value: { changed: true } });
		expect(table.get(row.id)).toMatchObject({ status: 'Verified', passedStages: ['1'] });
		expect(member!.roleIds).toEqual([]);
		vi.mocked(getVerificationRoleProblem).mockResolvedValue(null);
	});

	test('GIVEN a role the bot cannot manage THEN no role changes, and the member keeps waiting', async () => {
		const row = addRow(createRow({ flag }));
		vi.mocked(getVerificationRoleProblem).mockResolvedValueOnce('above');

		expect(await letIn()).toMatchObject({ ok: false, error: { code: 'RoleNotManageable' } });
		expect(member!.roleIds).toEqual([pendingRole]);
		expect(table.get(row.id)!.status).toBe('Waiting');
	});

	test('GIVEN a request made before the member left and joined again THEN this stay is not let in by it', async () => {
		const row = addRow(createRow({ flag }));
		const requestedAt = member!.joinedAt! - minute;

		expect(await letInVerificationMember(guildId, userId, moderatorId, origin(row.id, requestedAt))).toMatchObject({
			ok: false,
			error: { code: 'NotMember' }
		});
		expect(table.get(row.id)!.status).toBe('Waiting');
	});

	test('GIVEN a request on a row that is not the one of the member anymore THEN it is stale', async () => {
		addRow(createRow({ flag, status: 'Failed' }));
		const row = addRow(createRow({ flag }));

		expect(await letInVerificationMember(guildId, userId, moderatorId, origin('1'))).toMatchObject({ ok: false, error: { code: 'Stale' } });
		expect(table.get(row.id)!.status).toBe('Waiting');
	});
});

describe('kickVerificationMember', () => {
	const kick = (reason: string | null = null, asked = origin(null)) => kickVerificationMember(guildId, userId, moderatorId, reason, asked);

	test('GIVEN a member who waits THEN they are kicked in the name of the moderator and the row is resolved', async () => {
		const row = addRow(createRow({ flag }));

		expect(await kick('Raid', origin(row.id))).toEqual({ ok: true, value: { caseId: 42 } });
		expect(ModerationActions.kick.apply).toHaveBeenCalledWith(
			guild,
			expect.objectContaining({ reason: 'Raid', moderator: moderatorId }),
			expect.anything()
		);
		expect(table.get(row.id)).toMatchObject({ status: 'Kicked', resolution: 'Moderator', moderatorId, caseId: 42 });
	});

	test('GIVEN a member above the moderator who asked, or a bot with no permission THEN they are not kicked, and still wait', async () => {
		const row = addRow(createRow({ flag }));
		vi.mocked(getVerificationTargetProblem).mockResolvedValueOnce('moderation:actionTargetHigherHierarchyAuthor');
		expect(await kick()).toEqual({ ok: false, error: { code: 'NotAllowed', detail: 'moderation:actionTargetHigherHierarchyAuthor' } });

		vi.mocked(getMissingVerificationPermissions).mockResolvedValueOnce(['KickMembers']);
		expect(await kick()).toMatchObject({ ok: false, error: { code: 'MissingPermissions' } });

		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
		expect(table.get(row.id)!.status).toBe('Waiting');
	});

	test('GIVEN a kick Discord refuses THEN the member still waits', async () => {
		const row = addRow(createRow({ flag }));
		vi.mocked(ModerationActions.kick.apply).mockRejectedValueOnce(member!.refusal());

		expect(await kick()).toMatchObject({ ok: false, error: { code: 'Refused' } });
		expect(table.get(row.id)!.status).toBe('Waiting');
	});

	test('GIVEN a request made before the member left and joined again THEN this stay is not kicked by it', async () => {
		const row = addRow(createRow({ flag }));

		expect(await kick(null, origin(null, member!.joinedAt! - minute))).toMatchObject({ ok: false, error: { code: 'NotMember' } });
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
		expect(table.get(row.id)!.status).toBe('Waiting');
	});

	test('GIVEN a member who left THEN nothing is done and the request says so', async () => {
		member = null;

		expect(await kick()).toMatchObject({ ok: false, error: { code: 'NotMember' } });
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
	});
});
