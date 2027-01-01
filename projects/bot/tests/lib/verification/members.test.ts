import { ModerationActions } from '#lib/moderation/actions/index';
import { getVerificationTimeLimitTaskId } from '#lib/verification/jobs';
import { sendVerificationLog } from '#lib/verification/log';
import {
	advanceVerificationLocked,
	beginVerificationLocked,
	failVerificationStageLocked,
	leaveVerification,
	passVerificationStageLocked,
	recordWrongVerificationAnswerLocked,
	startAfterNativeOnboarding
} from '#lib/verification/members';
import { getMissingVerificationPermissions, getVerificationTargetProblem } from '#lib/verification/permissions';
import {
	carryLegacyVerificationPasses,
	carryUncopiedVerificationMembers,
	removeRetiredVerificationJobs,
	restoreVerificationTimeLimits,
	resumeVerification,
	runVerificationTimeLimit,
	syncVerificationTimeLimits
} from '#lib/verification/timeLimits';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { fetchLegacyVerificationPasses, fetchUncopiedVerificationMembers } from 'wolfstar-database';
import type { VerificationMember, VerificationStage } from 'wolfstar-database';
import { addRow, databaseMock, state, table } from './database';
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
vi.mock('#lib/moderation/actions/index', () => ({ ModerationActions: { kick: { apply: vi.fn() }, timeout: { apply: vi.fn() } } }));
vi.mock('#lib/moderation/common', () => ({ fetchGuildT: vi.fn(async () => (key: string) => key) }));
vi.mock('#lib/database', () => ({ fetchUserReportEnabled: vi.fn(async () => true) }));
vi.mock('#utils/functions', () => ({ getModeration: vi.fn(async () => ({ createLock: () => () => undefined })) }));
vi.mock('#lib/verification/permissions', () => ({
	getVerificationRoleProblem: vi.fn(async () => null),
	getMissingVerificationPermissions: vi.fn(async () => []),
	getVerificationTargetProblem: vi.fn(async () => null)
}));
vi.mock('#lib/verification/log', async (importOriginal) => ({
	...(await importOriginal<object>()),
	sendVerificationLog: vi.fn()
}));

const stageRole = '310';
const createTask = vi.fn(async (..._args: Array<unknown>) => undefined);
const deleteTask = vi.fn(async (..._args: Array<unknown>) => undefined);
const listTasks = vi.fn(async (..._args: Array<unknown>) => [] as Array<{ id?: string; name: string }>);

// The member Discord knows now, `null` once they left:
let member: MemberState | null;

const missingPermissions = () => new DiscordAPIError({ code: 50_013, message: 'Missing Permissions' }, 50_013, 403, 'PUT', 'https://discord.com', {});
const unknownMember = () => new DiscordAPIError({ code: 10_007, message: 'Unknown Member' }, 10_007, 404, 'GET', 'https://discord.com', {});

const getMember = () => createMember(member!);

function setStages(...stages: Array<VerificationStage>) {
	state.config = createConfig(stages);
}

/**
 * A row whose stage started eleven minutes ago, so its ten minutes ran out.
 */
function addExpiredRow(overrides: Partial<VerificationMember> = {}) {
	const startedAt = Date.now() - 11 * minute;
	return addRow(createRow({ stageStartedAt: startedAt, createdAt: startedAt, expiresAt: startedAt + 10 * minute, ...overrides }));
}

function scheduledJobIds() {
	return createTask.mock.calls.map((call) => (call[1] as { customJobOptions: { jobId: string } }).customJobOptions.jobId);
}

const jobOf = (row: VerificationMember, seconds = 600) => getVerificationTimeLimitTaskId(row.id, row.stageStartedAt! + seconds * 1000);
const logKinds = () => vi.mocked(sendVerificationLog).mock.calls.map((call) => call[3].kind);

beforeEach(() => {
	vi.clearAllMocks();
	table.clear();
	setStages(createStage('1', { failureAction: 'Kick' }));
	member = {
		roleIds: [],
		joinedAt: Date.now() - 12 * minute,
		completedOnboarding: false,
		bot: false,
		refuse: {},
		refusal: missingPermissions
	};
	createTask.mockImplementation(async () => undefined);
	listTasks.mockImplementation(async () => []);
	vi.mocked(ModerationActions.kick.apply)
		.mockReset()
		.mockResolvedValue({ id: 42 } as never);
	vi.mocked(ModerationActions.timeout.apply)
		.mockReset()
		.mockResolvedValue({ id: 43 } as never);
	Object.assign(container, {
		prisma: { orm: {} },
		redis: undefined,
		tasks: { create: createTask, delete: deleteTask, list: listTasks },
		logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
		gatewayClient: {
			guilds: { resolve: vi.fn(async () => guild), fetch: vi.fn(async () => guild) },
			members: {
				fetch: vi.fn(async () => {
					if (member === null) {
						throw unknownMember();
					}
					return getMember();
				})
			},
			users: { fetch: vi.fn(async () => ({ id: userId, toJSON: () => ({ id: userId }) })) }
		}
	});
});

describe('beginVerificationLocked', () => {
	test('GIVEN a member who joins THEN they wait on the first stage, with their time limit', async () => {
		const step = await beginVerificationLocked(getMember(), state.config);

		expect(step).toMatchObject({ kind: 'Waiting', stage: { id: '1' } });
		const [row] = table.values();
		expect(row).toMatchObject({ status: 'Waiting', stageId: '1', flag: null });
		expect(scheduledJobIds()).toEqual([jobOf(row)]);
	});

	test('GIVEN a member who pressed the button before the join was handled THEN their stage goes on', async () => {
		const row = addRow(createRow({ attempts: 1 }));

		expect(await beginVerificationLocked(getMember(), state.config)).toBeNull();
		expect([...table.values()]).toEqual([row]);
	});

	test('GIVEN a member who joined again while the bot was offline THEN what they did before does not count', async () => {
		const before = addExpiredRow({ status: 'Waiting', passedStages: ['1'] });
		member!.joinedAt = Date.now();

		await beginVerificationLocked(getMember(), state.config);

		expect(table.get(before.id)!.status).toBe('Left');
		expect([...table.values()].at(-1)).toMatchObject({ status: 'Waiting', stageId: '1', passedStages: [] });
	});

	test('GIVEN no stage, a bot, or the module off THEN nobody waits', async () => {
		setStages();
		expect(await beginVerificationLocked(getMember(), state.config)).toEqual({ kind: 'Done' });

		setStages(createStage('1'));
		member!.bot = true;
		expect(await beginVerificationLocked(getMember(), state.config)).toBeNull();

		member!.bot = false;
		expect(await beginVerificationLocked(getMember(), createConfig([createStage('1')], { verificationEnabled: false }))).toBeNull();
		expect(table.size).toBe(0);
	});

	test('GIVEN a time limit that cannot be scheduled THEN the member still waits, and the button schedules it again', async () => {
		createTask.mockRejectedValueOnce(new Error('Redis down'));
		await beginVerificationLocked(getMember(), state.config);
		expect(container.logger.error).toHaveBeenCalledOnce();

		createTask.mockClear();
		await advanceVerificationLocked(getMember(), state.config);
		expect(scheduledJobIds()).toEqual([jobOf([...table.values()][0])]);
	});
});

describe('a member who left and joined again at once', () => {
	test('GIVEN the row of the stay before, still within the tolerance THEN they start again', async () => {
		addRow(createRow({ status: 'Left', createdAt: member!.joinedAt! - 1000, passedStages: ['1'] }));

		expect(await beginVerificationLocked(getMember(), state.config)).toMatchObject({ kind: 'Waiting', stage: { id: '1' } });
		expect([...table.values()].at(-1)).toMatchObject({ status: 'Waiting', passedStages: [] });
	});
});

describe('advanceVerificationLocked', () => {
	test('GIVEN a NativeOnboarding stage THEN it starts only once the member completed the onboarding of Discord', async () => {
		setStages(createStage('1', { trigger: 'NativeOnboarding' }));
		await beginVerificationLocked(getMember(), state.config);
		const [row] = table.values();
		expect(row).toMatchObject({ stageId: '1', stageStartedAt: null, expiresAt: null });
		expect(createTask).not.toHaveBeenCalled();

		expect(await advanceVerificationLocked(getMember(), state.config)).toMatchObject({ kind: 'AwaitNativeOnboarding' });

		member!.completedOnboarding = true;
		expect(await startAfterNativeOnboarding(guildId, userId, true)).toMatchObject({ kind: 'Waiting' });
		expect(table.get(row.id)!.stageStartedAt).not.toBeNull();
		expect(createTask).toHaveBeenCalledOnce();
	});

	test('GIVEN a failed stage THEN the button starts it again with what was passed', async () => {
		setStages(createStage('1'), createStage('2'));
		addRow(createRow({ status: 'Failed', resolution: 'Attempts', stageId: '2', stageName: 'Stage 2', passedStages: ['1'], flag }));
		member!.roleIds = [pendingRole];

		expect(await advanceVerificationLocked(getMember(), state.config)).toMatchObject({ kind: 'Waiting', stage: { id: '2' } });
		expect([...table.values()].at(-1)).toMatchObject({ status: 'Waiting', attempts: 0, passedStages: ['1'], flag });
	});

	test('GIVEN a member of the allow list with no row THEN the button asks them nothing', async () => {
		const config = createConfig([createStage('1')], { verificationAllowedUsers: [userId] });
		expect(await advanceVerificationLocked(getMember(), config)).toEqual({ kind: 'Done' });
		expect(table.size).toBe(0);
	});

	test('GIVEN a stage disabled under a member THEN they go to the next one, with its time limit', async () => {
		setStages(createStage('1', { enabled: false }), createStage('2', { timeLimit: 120 }));
		const row = addRow(createRow({ attempts: 2 }));

		expect(await advanceVerificationLocked(getMember(), state.config)).toMatchObject({ kind: 'Waiting', stage: { id: '2' } });
		const moved = table.get(row.id)!;
		expect(moved).toMatchObject({ stageId: '2', attempts: 0 });
		expect(deleteTask).toHaveBeenCalledWith(getVerificationTimeLimitTaskId(row.id, row.expiresAt!));
		expect(scheduledJobIds()).toEqual([jobOf(moved, 120)]);
	});

	test('GIVEN the only stage deleted under a flagged member THEN they get the verified role for the pending one', async () => {
		setStages();
		const row = addRow(createRow({ flag }));
		member!.roleIds = [pendingRole];

		expect(await advanceVerificationLocked(getMember(), state.config)).toEqual({ kind: 'Done' });
		expect(member!.roleIds).toEqual([verifiedRole]);
		expect(table.get(row.id)).toMatchObject({ status: 'Verified', resolution: 'Stages' });
	});

	test('GIVEN roles Discord refuses to a member with no stage left THEN they still wait, and it is tried again later', async () => {
		setStages();
		const row = addRow(createRow({ flag }));
		member!.roleIds = [pendingRole];
		member!.refuse = { add: verifiedRole };

		expect(await advanceVerificationLocked(getMember(), state.config)).toMatchObject({ kind: 'Refused' });
		expect(table.get(row.id)!.status).toBe('Waiting');
		expect(createTask).toHaveBeenCalledOnce();
		expect(logKinds()).toEqual(['NotLetIn']);
	});

	test('GIVEN a flagged member without the pending role, a mute took it THEN the button still asks for their stage', async () => {
		const row = addRow(createRow({ flag }));

		expect(await advanceVerificationLocked(getMember(), state.config)).toMatchObject({ kind: 'Waiting', stage: { id: '1' } });
		expect(table.get(row.id)!.status).toBe('Waiting');
	});
});

describe('startAfterNativeOnboarding', () => {
	const native = createStage('1', { trigger: 'NativeOnboarding', failureAction: 'Kick' });

	beforeEach(() => {
		setStages(native, createStage('2'));
		member!.completedOnboarding = true;
	});

	test('GIVEN a member with no row who just joined and completes it now THEN the stage starts, with its time limit', async () => {
		expect(await startAfterNativeOnboarding(guildId, userId, true)).toMatchObject({ kind: 'Waiting', stage: { id: '1' } });
		expect(createTask).toHaveBeenCalledOnce();
	});

	test.each([
		['joined days ago', () => (member!.joinedAt = Date.now() - 3 * 86_400_000), true],
		['may have completed it before', () => undefined, false],
		['is allowed', () => (state.config = createConfig([native], { verificationAllowedUsers: [userId] })), true],
		['has a stage that starts at the join first', () => setStages(createStage('1'), { ...native, id: '2', position: 2 }), true]
	])('GIVEN a member with no row who %s THEN nothing starts for them', async (_name, arrange, completedNow) => {
		arrange();
		expect(await startAfterNativeOnboarding(guildId, userId, completedNow)).toBeNull();
		expect(table.size).toBe(0);
		expect(createTask).not.toHaveBeenCalled();
	});

	test('GIVEN a member who waits on a stage that starts at the join THEN no deadline starts for it', async () => {
		const row = addRow(createRow({ stageId: '2', passedStages: ['1'], stageStartedAt: null, expiresAt: null }));
		expect(await startAfterNativeOnboarding(guildId, userId, true)).toBeNull();
		expect(table.get(row.id)).toEqual(row);
	});
});

describe('passVerificationStageLocked', () => {
	test('GIVEN a stage with another after it THEN its role is given, and the next one starts', async () => {
		const stages = [createStage('1', { roleId: stageRole }), createStage('2')];
		setStages(...stages);
		const row = addRow(createRow({ attempts: 1 }));

		expect(await passVerificationStageLocked(getMember(), state.config, stages[0], row)).toMatchObject({
			kind: 'Passed',
			next: { kind: 'Waiting', stage: { id: '2' } }
		});
		expect(member!.roleIds).toEqual([stageRole]);
		expect(table.get(row.id)).toMatchObject({ status: 'Waiting', stageId: '2', attempts: 0, passedStages: ['1'] });
		expect(deleteTask).toHaveBeenCalledWith(getVerificationTimeLimitTaskId(row.id, row.expiresAt!));
	});

	test('GIVEN the last stage of a flagged member THEN they get the verified role for the pending one', async () => {
		const stage = createStage('1', { challenge: 'Trust' });
		setStages(stage);
		const row = addRow(createRow({ flag }));
		member!.roleIds = [pendingRole];

		expect(await passVerificationStageLocked(getMember(), state.config, stage, row, { trust: 2, linkedAccounts: 3 })).toEqual({
			kind: 'Passed',
			next: { kind: 'Done' }
		});
		expect(member!.roleIds).toEqual([verifiedRole]);
		expect(table.get(row.id)).toMatchObject({ status: 'Verified', resolution: 'Stages', trust: 2, linkedAccounts: 3 });
	});

	test('GIVEN the last stage of a member no rule flagged THEN they get no verified role', async () => {
		const stage = createStage('1');
		setStages(stage);

		await passVerificationStageLocked(getMember(), state.config, stage, addRow(createRow()));
		expect(member!.roleIds).toEqual([]);
	});

	test('GIVEN a role Discord refuses THEN the stage is not passed, and the member can pass it once the role can be given', async () => {
		const stage = createStage('1', { roleId: stageRole });
		setStages(stage);
		const row = addRow(createRow());
		member!.refuse = { add: stageRole };

		expect(await passVerificationStageLocked(getMember(), state.config, stage, row)).toMatchObject({ kind: 'RoleRefused' });
		expect(table.get(row.id)!.status).toBe('Waiting');

		member!.refuse = {};
		expect(await passVerificationStageLocked(getMember(), state.config, stage, row)).toMatchObject({ kind: 'Passed' });
		expect(table.get(row.id)!.status).toBe('Verified');
	});

	test('GIVEN the verified role refused at the last stage THEN the member keeps the pending role, and still waits on it', async () => {
		const stage = createStage('1');
		setStages(stage);
		const row = addRow(createRow({ flag }));
		member!.roleIds = [pendingRole];
		member!.refuse = { add: verifiedRole };

		expect(await passVerificationStageLocked(getMember(), state.config, stage, row)).toMatchObject({ kind: 'RoleRefused' });
		expect(member!.roleIds).toEqual([pendingRole]);
		expect(table.get(row.id)).toMatchObject({ status: 'Waiting', stageId: '1', passedStages: [] });
	});

	test('GIVEN the module off THEN the stage is passed, and the next one does not start', async () => {
		const stages = [createStage('1'), createStage('2')];
		const row = addRow(createRow());

		await passVerificationStageLocked(getMember(), createConfig(stages, { verificationEnabled: false }), stages[0], row);
		expect(table.get(row.id)).toMatchObject({ status: 'Waiting', stageId: '2', stageStartedAt: null, expiresAt: null });
		expect(createTask).not.toHaveBeenCalled();
	});

	test('GIVEN a row that moved meanwhile THEN nothing is passed', async () => {
		const row = addRow(createRow());
		table.set(row.id, { ...row, status: 'Failed' });

		expect(await passVerificationStageLocked(getMember(), state.config, state.config.stages[0], row)).toEqual({ kind: 'Stale' });
	});
});

describe('recordWrongVerificationAnswerLocked', () => {
	test('GIVEN wrong answers THEN they are counted, and the last one takes the failure action', async () => {
		const stage = createStage('1', { maxAttempts: 2, failureAction: 'Kick' });
		const row = addRow(createRow());

		expect(await recordWrongVerificationAnswerLocked(guild, state.config, stage, row)).toBe(1);
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();

		expect(await recordWrongVerificationAnswerLocked(guild, state.config, stage, table.get(row.id)!)).toBe(0);
		expect(table.get(row.id)).toMatchObject({ status: 'Kicked', resolution: 'Attempts', caseId: 42 });
	});

	test('GIVEN the same answer twice THEN it counts once', async () => {
		const stage = createStage('1');
		const row = addRow(createRow());

		await recordWrongVerificationAnswerLocked(guild, state.config, stage, row);
		expect(await recordWrongVerificationAnswerLocked(guild, state.config, stage, row)).toBeNull();
		expect(table.get(row.id)!.attempts).toBe(1);
	});
});

describe('failVerificationStageLocked', () => {
	test('GIVEN a stage with no action or a timeout THEN the member failed, and can try again', async () => {
		const none = addRow(createRow());
		expect(await failVerificationStageLocked(guild, state.config, createStage('1'), none, 'TimeLimit')).toBe('Failed');
		expect(table.get(none.id)).toMatchObject({ status: 'Failed', resolution: 'TimeLimit', caseId: null });

		const timedOut = addRow(createRow());
		const stage = createStage('1', { failureAction: 'Timeout', failureTimeout: 600 });
		await failVerificationStageLocked(guild, state.config, stage, timedOut, 'Attempts');
		expect(ModerationActions.timeout.apply).toHaveBeenCalledWith(
			guild,
			expect.objectContaining({ duration: 600_000 }),
			expect.objectContaining({ sendDirectMessage: false })
		);
		expect(table.get(timedOut.id)).toMatchObject({ status: 'Failed', caseId: 43 });
	});

	test('GIVEN a flagged member THEN they are told of the kick in a direct message', async () => {
		await failVerificationStageLocked(guild, state.config, state.config.stages[0], addRow(createRow({ flag })), 'TimeLimit');
		expect(ModerationActions.kick.apply).toHaveBeenCalledWith(guild, expect.anything(), { sendDirectMessage: true });
	});

	test('GIVEN a kick Discord refuses after the last wrong answer THEN the member still waits, and a job tries again later', async () => {
		const stage = createStage('1', { timeLimit: 0, failureAction: 'Kick' });
		const row = addRow(createRow({ attempts: 3 }));
		vi.mocked(ModerationActions.kick.apply).mockRejectedValue(new Error('Gateway down'));

		expect(await failVerificationStageLocked(guild, state.config, stage, row, 'Attempts')).toBe('Refused');
		expect(table.get(row.id)!.status).toBe('Waiting');
		expect(createTask).toHaveBeenCalledOnce();
	});
});

describe('a failure action the bot cannot take', () => {
	const stage = createStage('1', { failureAction: 'Kick' });

	test.each([
		['a permission it lacks', () => vi.mocked(getMissingVerificationPermissions).mockResolvedValueOnce(['KickMembers'])],
		['a member above it', () => vi.mocked(getVerificationTargetProblem).mockResolvedValueOnce('above')]
	])('GIVEN %s THEN nothing is tried, so the member is not told of a kick', async (_why, refuse) => {
		refuse();
		const row = addRow(createRow({ flag }));

		expect(await failVerificationStageLocked(guild, state.config, stage, row, 'TimeLimit')).toBe('Refused');
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
		expect(table.get(row.id)!.status).toBe('Waiting');
	});

	test('GIVEN the button pressed again and again THEN one job tries again', async () => {
		const row = addRow(createRow());
		vi.mocked(ModerationActions.kick.apply).mockRejectedValue(new Error('Gateway down'));

		await failVerificationStageLocked(guild, state.config, stage, row, 'TimeLimit');
		await failVerificationStageLocked(guild, state.config, stage, row, 'TimeLimit');
		expect(new Set(scheduledJobIds()).size).toBe(1);
	});
});

describe('leaveVerification', () => {
	test('GIVEN a member who waited and left THEN their time limit goes, and the log tells only the flagged ones', async () => {
		const row = addRow(createRow());
		await leaveVerification(guildId, { id: userId } as never);
		expect(table.get(row.id)!.status).toBe('Left');
		expect(deleteTask).toHaveBeenCalledWith(getVerificationTimeLimitTaskId(row.id, row.expiresAt!));
		expect(sendVerificationLog).not.toHaveBeenCalled();

		addRow(createRow({ flag }));
		await leaveVerification(guildId, { id: userId } as never);
		expect(logKinds()).toEqual(['Left']);
	});
});

describe('runVerificationTimeLimit', () => {
	test('GIVEN a member whose time ran out THEN the failure action is taken once', async () => {
		const row = addExpiredRow();

		expect(await runVerificationTimeLimit(row.id, row.expiresAt!)).toBe('Failed');
		expect(table.get(row.id)).toMatchObject({ status: 'Kicked', resolution: 'TimeLimit', caseId: 42 });

		expect(await runVerificationTimeLimit(row.id, row.expiresAt!)).toBe('Done');
		expect(ModerationActions.kick.apply).toHaveBeenCalledOnce();
	});

	test('GIVEN the module off THEN the member is not kicked and still waits', async () => {
		state.config = createConfig([createStage('1', { failureAction: 'Kick' })], { verificationEnabled: false });
		const row = addExpiredRow();

		expect(await runVerificationTimeLimit(row.id, row.expiresAt!)).toBe('Off');
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
		expect(table.get(row.id)!.status).toBe('Waiting');
	});

	test('GIVEN the stage off or deleted THEN the member is not kicked: they go on to the next one, or in', async () => {
		setStages(createStage('1', { enabled: false, failureAction: 'Kick' }), createStage('2'));
		const disabled = addExpiredRow();
		expect(await runVerificationTimeLimit(disabled.id, disabled.expiresAt!)).toBe('Moved');
		expect(table.get(disabled.id)).toMatchObject({ status: 'Waiting', stageId: '2' });

		setStages();
		const deleted = addExpiredRow({ stageId: null });
		expect(await runVerificationTimeLimit(deleted.id, deleted.expiresAt!)).toBe('LetIn');
		expect(table.get(deleted.id)!.status).toBe('Verified');
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
	});

	test.each([
		['who left', null],
		['who left and joined again', -minute]
	])('GIVEN a member %s while the bot did not see it THEN the deadline of the earlier stay does nothing to them', async (_, joined) => {
		const row = addExpiredRow();
		if (joined === null) {
			member = null;
		} else {
			member!.joinedAt = Date.now() + joined;
		}

		expect(await runVerificationTimeLimit(row.id, row.expiresAt!)).toBe('Left');
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
		expect(table.get(row.id)!.status).toBe('Left');
	});

	test('GIVEN a flagged member let in by hand THEN they are not kicked', async () => {
		const row = addExpiredRow({ flag });
		member!.roleIds = [pendingRole, verifiedRole];

		expect(await runVerificationTimeLimit(row.id, row.expiresAt!)).toBe('LetIn');
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
		expect(table.get(row.id)).toMatchObject({ status: 'Verified', resolution: 'Moderator', moderatorId: null });
	});

	test('GIVEN one role that is pending and verified THEN the flagged member who holds it is still failed', async () => {
		state.config = createConfig([createStage('1', { failureAction: 'Kick' })], { verificationVerifiedRole: pendingRole });
		const row = addExpiredRow({ flag });
		member!.roleIds = [pendingRole];

		expect(await runVerificationTimeLimit(row.id, row.expiresAt!)).toBe('Failed');
	});

	test('GIVEN a time limit made longer since THEN a job with an ID of its own is scheduled, since the running one keeps its ID', async () => {
		setStages(createStage('1', { timeLimit: 1200, failureAction: 'Kick' }));
		const row = addExpiredRow();

		expect(await runVerificationTimeLimit(row.id, row.expiresAt!)).toBe('Later');
		expect(scheduledJobIds()).toEqual([jobOf(row, 1200)]);
		expect(table.get(row.id)!.expiresAt).toBe(row.stageStartedAt! + 1_200_000);
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
	});

	test('GIVEN a kick Discord refuses THEN the member still waits, so the job is tried again', async () => {
		const row = addExpiredRow();
		vi.mocked(ModerationActions.kick.apply).mockRejectedValue(missingPermissions());

		expect(await runVerificationTimeLimit(row.id, row.expiresAt!)).toBe('Refused');
		expect(table.get(row.id)!.status).toBe('Waiting');
		expect(createTask).not.toHaveBeenCalled();
		expect(sendVerificationLog).toHaveBeenCalledWith(
			guild,
			logChannel,
			expect.anything(),
			expect.objectContaining({ kind: 'StageFailed', outcome: expect.objectContaining({ kind: 'Refused' }) })
		);
	});
});

describe('syncVerificationTimeLimits', () => {
	test('GIVEN a time limit edited THEN the members who wait get the new deadline, and a member of a deleted stage goes on', async () => {
		setStages(createStage('1', { timeLimit: 300 }), createStage('2', { timeLimit: 120 }), createStage('3', { timeLimit: 0 }));
		const first = addRow(createRow());
		const second = addRow(createRow({ stageId: '2', userId: '1' }));
		const third = addRow(createRow({ stageId: '3', userId: '2' }));
		const orphan = addRow(createRow({ stageId: null, userId: '3', passedStages: ['1', '2', '3'] }));

		expect(await syncVerificationTimeLimits(guildId)).toEqual({ scheduled: 2, moved: 1 });
		expect(scheduledJobIds().sort()).toEqual([jobOf(first, 300), jobOf(second, 120)].sort());
		expect(table.get(third.id)!.expiresAt).toBeNull();
		expect(table.get(orphan.id)!.status).toBe('Verified');
	});

	test('GIVEN a stage that waits for the onboarding of Discord THEN it does not start', async () => {
		const row = addRow(createRow({ stageStartedAt: null, expiresAt: null }));

		await syncVerificationTimeLimits(guildId);
		expect(table.get(row.id)!.stageStartedAt).toBeNull();
		expect(createTask).not.toHaveBeenCalled();
	});

	test('GIVEN a stage created and started while the time limits are synced THEN its member is not moved', async () => {
		const created = createStage('2');
		let row: VerificationMember | undefined;
		// Another administrator creates a stage, and a member starts it, once the rows are read:
		databaseMock.fetchWaitingVerificationMembers.mockImplementationOnce(async () => {
			const rows = [addRow(createRow({ userId: '4' }))];
			setStages(createStage('1'), created);
			row = addRow(createRow({ stageId: '2' }));
			return rows;
		});

		await syncVerificationTimeLimits(guildId);
		expect(table.get(row!.id)).toMatchObject({ status: 'Waiting', stageId: '2' });
	});

	test('GIVEN a member whose move fails THEN the others still get their time limit', async () => {
		vi.mocked(container.gatewayClient.members.fetch).mockRejectedValueOnce(new Error('boom'));
		addRow(createRow({ stageId: null, userId: '1' }));
		const row = addRow(createRow());

		expect(await syncVerificationTimeLimits(guildId)).toEqual({ scheduled: 1, moved: 0 });
		expect(scheduledJobIds()).toEqual([jobOf(row)]);
		expect(container.logger.error).toHaveBeenCalledOnce();
	});
});

describe('the switch and the start of the bot', () => {
	test('GIVEN the module switched on THEN the members who wait get their deadline again', async () => {
		const row = addRow(createRow());

		await resumeVerification(guildId, false, true);
		expect(scheduledJobIds()).toEqual([jobOf(row)]);
	});

	test.each([
		['a member who joined today', () => undefined, {}],
		['a flagged member who joined long ago', () => (member!.joinedAt = Date.now() - 30 * 86_400_000), { flag }]
	])(
		'GIVEN %s who passed a stage while the module was off THEN the next one starts with the switch, from then',
		async (_name, arrange, overrides) => {
			arrange();
			setStages(createStage('1'), createStage('2', { timeLimit: 120 }));
			const row = addRow(
				createRow({
					stageId: '2',
					passedStages: ['1'],
					stageStartedAt: null,
					expiresAt: null,
					...overrides
				})
			);

			await resumeVerification(guildId, false, true);
			const started = table.get(row.id)!;
			expect(started).toMatchObject({
				status: 'Waiting',
				stageId: '2',
				passedStages: ['1']
			});
			expect(started.stageStartedAt).toBeGreaterThan(Date.now() - minute);
			expect(scheduledJobIds()).toEqual([jobOf(started, 120)]);
		}
	);

	test('GIVEN a member nobody flagged who joined long ago THEN the switch starts no time limit that would remove them', async () => {
		member!.joinedAt = Date.now() - 30 * 86_400_000;
		const row = addRow(createRow({ stageStartedAt: null, expiresAt: null }));

		await resumeVerification(guildId, false, true);
		expect(table.get(row.id)).toEqual(row);
		expect(createTask).not.toHaveBeenCalled();
	});

	test('GIVEN a stage that waits for the onboarding of Discord THEN the switch does not start it before they completed it', async () => {
		setStages(createStage('1', { trigger: 'NativeOnboarding' }));
		const row = addRow(createRow({ stageStartedAt: null, expiresAt: null }));

		await resumeVerification(guildId, false, true);
		expect(table.get(row.id)!.stageStartedAt).toBeNull();

		member!.completedOnboarding = true;
		await resumeVerification(guildId, false, true);
		expect(table.get(row.id)!.stageStartedAt).not.toBeNull();
	});

	test.each([
		[true, true],
		[true, false],
		[false, false]
	])('GIVEN the module that was %s and is %s THEN no deadline is scheduled', async (previous, next) => {
		addRow(createRow());

		await resumeVerification(guildId, previous, next);
		expect(createTask).not.toHaveBeenCalled();
	});

	test('GIVEN the bot that starts THEN the members of its own guilds get their time limit', async () => {
		const row = addRow(createRow());
		addRow(createRow({ guildId: '1' }));

		await restoreVerificationTimeLimits((id) => id === guildId);
		expect(scheduledJobIds()).toEqual([jobOf(row)]);
	});

	test('GIVEN members the bot of before held last THEN they wait in the verification, flag included', async () => {
		vi.mocked(fetchUncopiedVerificationMembers).mockResolvedValueOnce([
			{ guildId, userId, flag },
			{ guildId: 'other', userId, flag }
		]);

		expect(await carryUncopiedVerificationMembers((id) => id === guildId)).toBe(1);
		const rows = [...table.values()];
		expect(rows).toMatchObject([{ guildId, status: 'Waiting', stageId: '1', flag }]);
		expect(scheduledJobIds()).toEqual([jobOf(rows[0])]);
	});

	test('GIVEN a stage the member passed on the bot of before after the copy THEN they wait on the next one, and its old deadline does nothing', async () => {
		setStages(createStage('1', { failureAction: 'Kick' }), createStage('2'));
		const row = addExpiredRow();
		vi.mocked(fetchLegacyVerificationPasses).mockResolvedValueOnce([
			{ guildId, userId, stage: { kind: 'Stage', id: '1' }, passedAt: Date.now() - minute }
		]);

		expect(await carryLegacyVerificationPasses((id) => id === guildId)).toBe(1);
		await restoreVerificationTimeLimits((id) => id === guildId);
		const moved = table.get(row.id)!;
		expect(moved).toMatchObject({ status: 'Waiting', stageId: '2', passedStages: ['1'] });
		expect(scheduledJobIds()).toEqual([jobOf(moved)]);
	});

	test('GIVEN a flagged member the checkpoint let in THEN the Trust stage counts as passed, and they are in', async () => {
		setStages(createStage('7', { challenge: 'Trust', audience: 'Flagged', failureAction: 'Kick' }));
		const row = addExpiredRow({ flag, stageId: '7' });
		vi.mocked(fetchLegacyVerificationPasses).mockResolvedValueOnce([{ guildId, userId, stage: { kind: 'Trust' }, passedAt: Date.now() }]);

		expect(await carryLegacyVerificationPasses(() => true)).toBe(1);
		await restoreVerificationTimeLimits(() => true);
		expect(table.get(row.id)).toMatchObject({ status: 'Verified', passedStages: ['7'] });
		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
	});

	test('GIVEN a Trust stage made after the checkpoint let the member in THEN they still have to pass it', async () => {
		const passedAt = Date.now() - minute;
		setStages(createStage('1'), createStage('8', { challenge: 'Trust', createdAt: passedAt + 1000 }));
		const row = addRow(createRow());
		vi.mocked(fetchLegacyVerificationPasses).mockResolvedValueOnce([{ guildId, userId, stage: { kind: 'Trust' }, passedAt }]);

		expect(await carryLegacyVerificationPasses(() => true)).toBe(0);
		expect(table.get(row.id)).toEqual(row);
	});

	test.each([
		['before they joined again', { passedAt: 1 }, undefined],
		['and is on already', {}, ['1']],
		['in the guild of another process', { guildId: 'other' }, undefined]
	])('GIVEN a stage passed %s THEN nothing changes', async (_name, pass, passedStages) => {
		const row = addRow(createRow(passedStages === undefined ? {} : { passedStages, stageId: '2' }));
		vi.mocked(fetchLegacyVerificationPasses).mockResolvedValueOnce([
			{ guildId, userId, stage: { kind: 'Stage', id: '1' }, passedAt: Date.now(), ...pass }
		]);

		expect(await carryLegacyVerificationPasses((id) => id === guildId)).toBe(0);
		expect(table.get(row.id)).toEqual(row);
	});

	test('GIVEN the jobs of the two old modules THEN they are removed, and no other', async () => {
		listTasks.mockResolvedValueOnce([
			{ id: 'joinguard-checkpoint-5', name: 'joinGuardCheckpointTimeout' },
			{ id: 'onboarding-7-1', name: 'onboardingTimeLimit' },
			{ id: 'moderation-1-2', name: 'moderationEndBan' }
		]);

		expect(await removeRetiredVerificationJobs()).toBe(2);
		expect(deleteTask.mock.calls.map(([id]) => id)).toEqual(['joinguard-checkpoint-5', 'onboarding-7-1']);
	});
});
