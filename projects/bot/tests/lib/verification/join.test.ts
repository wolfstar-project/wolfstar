import { ModerationActions } from '#lib/moderation/actions/index';
import { trackAntiRaidJoin } from '#lib/moderation/antiraid/track';
import { guardJoiningMember } from '#lib/verification/join';
import { scheduleVerificationJob } from '#lib/verification/jobs';
import { sendVerificationLog } from '#lib/verification/log';
import type { VerificationLogEntry } from '#lib/verification/log';
import { getMissingVerificationPermissions, getVerificationRoleProblem, getVerificationTargetProblem } from '#lib/verification/permissions';
import { recordSharedBan } from '#lib/verification/sharedBans';
import { DiscordSnowflake } from '@sapphire/snowflake';
import { container } from '@wolfstar/http-framework';
import type { GuildMember } from '@wolfstar/plugin-gateway';
import type { VerificationRule, VerificationSettings, VerificationStage } from 'wolfstar-database';
import { addRow, databaseMock, state, storeMock, table } from './database';
import { createConfig, createRow, createRule, createStage, guildId, pendingRole } from './fixtures';

vi.mock('wolfstar-database', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import('./database')).databaseMock
}));
vi.mock('#lib/verification/store', async () => (await import('./database')).storeMock);
vi.mock('#lib/moderation/antiraid/track', () => ({ trackAntiRaidJoin: vi.fn(async () => ({ kind: 'None' })) }));
vi.mock('#lib/verification/jobs', async (importOriginal) => {
	const scheduleVerificationJob = vi.fn(async () => undefined);
	return {
		...(await importOriginal<object>()),
		scheduleVerificationJob,
		ensureVerificationTimeLimit: vi.fn(async () => undefined)
	};
});
vi.mock('#lib/moderation/actions/index', () => ({ ModerationActions: { kick: { apply: vi.fn() }, ban: { apply: vi.fn() } } }));
vi.mock('#lib/moderation/common', () => ({ fetchGuildT: vi.fn(async () => (key: string) => key), classifyDirectMessageError: vi.fn() }));
vi.mock('#lib/moderation/appeals', () => ({ shouldLinkAppeal: vi.fn(async () => false), getAppealUrl: vi.fn() }));
vi.mock('#lib/database', () => ({ fetchUserReportEnabled: vi.fn(async () => true) }));
vi.mock('#utils/functions', () => ({
	getModeration: vi.fn(async () => ({ createLock: () => () => undefined })),
	getStickyRoles: vi.fn(async () => ({ fetch: async () => stickyRoles }))
}));
vi.mock('#lib/verification/permissions', () => ({
	getMissingVerificationPermissions: vi.fn(async () => []),
	getMissingVerificationChannelPermissions: vi.fn(async () => []),
	getVerificationRoleProblem: vi.fn(async () => null),
	getVerificationTargetProblem: vi.fn(async () => null)
}));
vi.mock('#lib/verification/sharedBans', () => ({ recordSharedBan: vi.fn(async () => undefined) }));
vi.mock('#lib/verification/log', async (importOriginal) => ({
	...(await importOriginal<object>()),
	sendVerificationLog: vi.fn()
}));

let stickyRoles: Array<string> = [];
const now = Date.UTC(2026, 9, 27, 12);
const userId = DiscordSnowflake.generate({ timestamp: now - 3_600_000 }).toString();
const createMessage = vi.fn(async () => ({ id: '1' }));
const send = vi.fn(async (_body: unknown) => undefined);
const guild = { id: guildId, name: 'Server' };

// The one of a guild that checks the flagged members on the website, as the migration makes it from the old checkpoint:
const trust = createStage('5', { audience: 'Flagged', challenge: 'Trust', timeLimit: 86_400, failureAction: 'Kick' });
const everyone = createStage('6');

type JoiningMember = GuildMember & { roles: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> } };

function createMember(roleIds: Array<string> = []): JoiningMember {
	const user = {
		id: userId,
		username: 'raider',
		globalName: null,
		avatar: null,
		bot: false,
		flags: { bitField: 0 },
		send,
		toJSON: () => ({ id: userId, username: 'raider', discriminator: '0', avatar: null, global_name: null })
	};
	return {
		id: userId,
		guildId,
		user,
		joinedTimestamp: now,
		flags: { has: () => false },
		fetchUser: async () => user,
		fetchGuild: async () => guild,
		roles: { ids: roleIds, add: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) }
	} as never;
}

function configure(rules: Array<VerificationRule>, overrides: Partial<VerificationSettings> = {}, stages: Array<VerificationStage> = [trust]) {
	state.config = createConfig(stages, overrides, rules);
}

function readLog() {
	expect(sendVerificationLog).toHaveBeenCalledTimes(1);
	return vi.mocked(sendVerificationLog).mock.calls[0][3] as Extract<VerificationLogEntry, { kind: 'Matched' }>;
}

const rows = () => [...table.values()];

beforeEach(() => {
	vi.clearAllMocks();
	table.clear();
	stickyRoles = [];
	vi.mocked(trackAntiRaidJoin).mockResolvedValue({ kind: 'None' });
	vi.mocked(ModerationActions.ban.apply).mockResolvedValue({ id: 9 } as never);
	vi.mocked(ModerationActions.kick.apply).mockResolvedValue({ id: 8 } as never);
	Object.assign(container, {
		prisma: { orm: {} },
		logger: { debug: vi.fn(), error: vi.fn() },
		gatewayClient: { user: { id: '1' }, api: { channels: { createMessage } } }
	});
});

describe('guardJoiningMember', () => {
	const young = { accountAgeMax: 86_400 };

	test('GIVEN a member a ban rule matches THEN they are told once, banned as a case and put on the shared ban list', async () => {
		configure([createRule({ ...young, hardAction: 'Ban', directMessage: true, roleId: '100' })]);

		await guardJoiningMember(createMember(), now);

		expect(send).toHaveBeenCalledTimes(1);
		expect(ModerationActions.ban.apply).toHaveBeenCalledWith(
			guild,
			expect.objectContaining({ reason: 'events/verification:caseReason' }),
			expect.objectContaining({ sendDirectMessage: false })
		);
		expect(recordSharedBan).toHaveBeenCalledWith({ guildId, userId, caseId: 9, source: 'JoinGuard' });
		expect(rows()).toMatchObject([{ status: 'Banned', resolution: 'Rule', caseId: 9, flag: { ruleName: 'New accounts' } }]);
		expect(readLog()).toMatchObject({ outcome: { kind: 'Banned', caseId: 9 }, roles: [], directMessage: 'Sent' });
	});

	test('GIVEN a kick the bot has no permission for THEN nothing is taken and the log says what is missing', async () => {
		configure([createRule({ ...young, hardAction: 'Kick' })]);
		vi.mocked(getMissingVerificationPermissions).mockResolvedValueOnce(['KickMembers']);

		await guardJoiningMember(createMember(), now);

		expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
		expect(readLog()).toMatchObject({ outcome: { kind: 'None' }, errors: ['events/verification:errorMissingPermissions'] });
	});

	test('GIVEN a member the bot cannot act on THEN they are not told they are removed, and nothing is taken', async () => {
		configure([createRule({ ...young, hardAction: 'Ban', directMessage: true })]);
		vi.mocked(getVerificationTargetProblem).mockResolvedValueOnce('moderation:actionTargetHigherHierarchyWolf');

		await guardJoiningMember(createMember(), now);

		expect(ModerationActions.ban.apply).not.toHaveBeenCalled();
		expect(recordSharedBan).not.toHaveBeenCalled();
		expect(send).toHaveBeenCalledWith({ content: expect.not.stringContaining('directMessageBanned') });
		expect(readLog()).toMatchObject({ outcome: { kind: 'None' }, errors: ['events/verification:errorTarget'] });
	});

	test('GIVEN a member a rule flags THEN they get the pending role, wait on the stage for the flagged ones and are told where to pass it', async () => {
		configure([createRule({ ...young, verify: true })]);
		const member = createMember();

		await guardJoiningMember(member, now);

		expect(member.roles.add).toHaveBeenCalledWith(pendingRole, 'events/verification:pendingRoleReason');
		expect(rows()).toMatchObject([
			{ status: 'Waiting', stageId: '5', stageStartedAt: now, expiresAt: now + 86_400_000, flag: { ruleId: '1', ruleName: 'New accounts' } }
		]);
		expect(scheduleVerificationJob).toHaveBeenCalledWith('1', now + 86_400_000);
		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith({ content: expect.stringContaining('directMessageHeld') });
		expect(readLog()).toMatchObject({ outcome: { kind: 'Held', stage: 'Stage 5', expiresAt: now + 86_400_000 } });
	});

	test('GIVEN a flagged member who pressed the button before the join was handled THEN what they passed is kept', async () => {
		configure([createRule({ ...young, verify: true })], {}, [everyone, trust]);
		const before = addRow(createRow({ userId, status: 'Verified', resolution: 'Stages', passedStages: ['6'], createdAt: now }));

		await guardJoiningMember(createMember(), now);

		expect(table.get(before.id)!.status).toBe('Verified');
		expect(rows().at(-1)).toMatchObject({ status: 'Waiting', stageId: '5', passedStages: ['6'] });
	});

	test('GIVEN no stage for the flagged members THEN the member is not held, the log says so, and they start the others', async () => {
		configure([createRule({ ...young, verify: true })], {}, [everyone]);
		const member = createMember();

		await guardJoiningMember(member, now);

		expect(member.roles.add).not.toHaveBeenCalled();
		expect(readLog()).toMatchObject({ outcome: { kind: 'None' }, noFlaggedStage: true });
		expect(rows()).toMatchObject([{ status: 'Waiting', stageId: '6', flag: null }]);
	});

	test('GIVEN a member no rule matches THEN they start the stages for everybody, with no log nor direct message', async () => {
		configure([createRule({ accountAgeMax: 60, hardAction: 'Ban' })], {}, [trust, everyone]);

		expect(await guardJoiningMember(createMember(), now)).toBeNull();
		expect(rows()).toMatchObject([{ status: 'Waiting', stageId: '6', flag: null }]);
		expect(sendVerificationLog).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	describe('a member who joins in raid mode', () => {
		const mode = { startedAt: now, endsAt: now + 900_000, trigger: { kind: 'Automatic', joins: 10 } } as const;
		const raid = (antiRaidKickMembers: boolean) => ({ kind: 'RaidMode', mode, settings: { antiRaidKickMembers } }) as never;

		test('GIVEN a module with no rule THEN the member is held, with the raid mode named as the rule', async () => {
			vi.mocked(trackAntiRaidJoin).mockResolvedValue(raid(false));
			configure([]);

			await guardJoiningMember(createMember(), now);

			expect(rows()).toMatchObject([{ status: 'Waiting', stageId: '5', flag: { ruleId: 'anti-raid', ruleName: 'Raid mode' } }]);
			expect(send).toHaveBeenCalledTimes(1);
			expect(readLog()).toMatchObject({ rules: ['Raid mode'], outcome: { kind: 'Held' } });
		});

		test('GIVEN the module off THEN the member is not held, and the log says why', async () => {
			vi.mocked(trackAntiRaidJoin).mockResolvedValue(raid(false));
			configure([], { verificationEnabled: false });
			const member = createMember();

			await guardJoiningMember(member, now);

			expect(member.roles.add).not.toHaveBeenCalled();
			expect(rows()).toEqual([]);
			expect(readLog()).toMatchObject({ outcome: { kind: 'None' }, noFlaggedStage: true });
		});

		test('GIVEN kick members on THEN the member is kicked as a case, the module off included', async () => {
			vi.mocked(trackAntiRaidJoin).mockResolvedValue(raid(true));
			configure([], { verificationEnabled: false });

			await guardJoiningMember(createMember(), now);

			expect(ModerationActions.kick.apply).toHaveBeenCalledWith(
				guild,
				expect.objectContaining({ reason: 'events/verification:caseReason' }),
				expect.anything()
			);
			expect(readLog()).toMatchObject({ outcome: { kind: 'Kicked', caseId: 8 } });
		});

		test('GIVEN a member of the allow list THEN they are not held', async () => {
			vi.mocked(trackAntiRaidJoin).mockResolvedValue(raid(true));
			configure([], { verificationAllowedUsers: [userId] });

			await guardJoiningMember(createMember(), now);

			expect(ModerationActions.kick.apply).not.toHaveBeenCalled();
			expect(sendVerificationLog).not.toHaveBeenCalled();
		});

		test('GIVEN a rule that matches too THEN the raid mode does not take its place', async () => {
			vi.mocked(trackAntiRaidJoin).mockResolvedValue(raid(false));
			configure([createRule({ ...young, hardAction: 'Ban' })]);

			await guardJoiningMember(createMember(), now);

			expect(ModerationActions.ban.apply).toHaveBeenCalled();
			expect(readLog()).toMatchObject({ rules: ['New accounts', 'Raid mode'], outcome: { kind: 'Banned' } });
		});
	});

	describe('a member who cannot be held', () => {
		const flags = createRule({ ...young, verify: true });
		const refused = () => Object.assign(new Error('Missing Permissions'), { code: 50_013 });

		function expectNotHeld() {
			expect(readLog()).toMatchObject({ outcome: { kind: 'None' }, errors: [expect.any(String)] });
			expect(send).toHaveBeenCalledWith({ content: expect.not.stringContaining('directMessageHeld') });
			// They pass the stages for everybody, as the others do:
			expect(rows()).toMatchObject([{ status: 'Waiting', stageId: '6', flag: null }]);
		}

		beforeEach(() => configure([flags], {}, [trust, everyone]));

		test('GIVEN a pending role the bot cannot give THEN the member is not held, the time limit would read them as let in', async () => {
			vi.mocked(getVerificationRoleProblem).mockResolvedValueOnce('above');
			const member = createMember();

			await guardJoiningMember(member, now);

			expect(member.roles.add).not.toHaveBeenCalled();
			expectNotHeld();
		});

		test('GIVEN a pending role Discord refuses THEN the member is not held either', async () => {
			const member = createMember();
			member.roles.add.mockRejectedValueOnce(refused());

			await guardJoiningMember(member, now);

			expect(member.roles.remove).not.toHaveBeenCalled();
			expectNotHeld();
		});

		test('GIVEN a row that cannot be written THEN the pending role is taken back', async () => {
			databaseMock.createVerificationMember.mockRejectedValueOnce(new Error('connection lost'));
			const member = createMember();

			await guardJoiningMember(member, now);

			expect(member.roles.remove).toHaveBeenCalledWith(pendingRole, expect.any(String));
			expectNotHeld();
		});

		test('GIVEN a time limit that cannot be scheduled THEN the row goes and the pending role is taken back', async () => {
			vi.mocked(scheduleVerificationJob).mockRejectedValueOnce(new Error('Connection is closed.'));
			const member = createMember();

			await guardJoiningMember(member, now);

			expect(member.roles.remove).toHaveBeenCalledWith(pendingRole, expect.any(String));
			expectNotHeld();
		});

		test('GIVEN the same role as pending and verified THEN nobody is held', async () => {
			configure([flags], { verificationVerifiedRole: pendingRole }, [trust, everyone]);
			const member = createMember();

			await guardJoiningMember(member, now);

			expect(member.roles.add).not.toHaveBeenCalled();
			expectNotHeld();
		});
	});

	test('GIVEN a stage with no time limit THEN the member waits with no job', async () => {
		configure([createRule({ ...young, verify: true })], {}, [{ ...trust, timeLimit: 0 }]);

		await guardJoiningMember(createMember(), now);

		expect(scheduleVerificationJob).not.toHaveBeenCalled();
		expect(readLog()).toMatchObject({ outcome: { kind: 'Held', expiresAt: null } });
	});

	test('GIVEN a kick that failed THEN the member starts the stages for everybody', async () => {
		configure([createRule({ ...young, hardAction: 'Kick' })], {}, [everyone]);
		vi.mocked(ModerationActions.kick.apply).mockRejectedValueOnce(new Error('Missing Permissions'));

		await guardJoiningMember(createMember(), now);

		expect(readLog()).toMatchObject({ outcome: { kind: 'None' }, errors: [expect.any(String)] });
		expect(rows()).toMatchObject([{ status: 'Waiting', stageId: '6' }]);
	});

	test('GIVEN a flagged member THEN the roles, the alerts and the log wait for no lock of theirs', async () => {
		configure([createRule({ ...young, verify: true, roleId: '100', alertChannelId: '200' })]);
		const member = createMember();
		let held: { roles: number; alerts: number } | null = null;
		vi.mocked(storeMock.withVerificationMemberLock).mockImplementationOnce(async (_guildId, _userId, callback) => {
			const result = await callback();
			held = { roles: member.roles.add.mock.calls.length, alerts: createMessage.mock.calls.length };
			return result;
		});

		await guardJoiningMember(member, now);

		// Under the lock they only got the pending role:
		expect(held).toEqual({ roles: 1, alerts: 0 });
		expect(member.roles.add).toHaveBeenCalledTimes(2);
		expect(createMessage).toHaveBeenCalledOnce();
	});

	test('GIVEN a rule that gives the pending role too, and a member let in meanwhile THEN the role does not come back', async () => {
		configure([
			createRule({
				...young,
				verify: true,
				directMessage: true,
				roleId: pendingRole
			})
		]);
		const member = createMember();
		// They pass their last stage while the bot writes to them:
		send.mockImplementationOnce(async () => {
			const [row] = rows();
			table.set(row.id, {
				...row,
				status: 'Verified',
				resolution: 'Stages'
			});
		});

		await guardJoiningMember(member, now);

		expect(member.roles.add).toHaveBeenCalledOnce();
		expect(readLog()).toMatchObject({
			outcome: { kind: 'Held' },
			roles: [pendingRole]
		});
	});

	test('GIVEN a rule that only gives the pending role THEN a member let in meanwhile does not get it, another one does', async () => {
		configure(
			[
				createRule({
					...young,
					directMessage: true,
					roleId: pendingRole
				})
			],
			{},
			[everyone]
		);
		const waits = createMember();
		await guardJoiningMember(waits, now);
		expect(waits.roles.add).toHaveBeenCalledWith(pendingRole, 'events/verification:ruleRoleReason');

		table.clear();
		send.mockImplementationOnce(async () => {
			const [row] = rows();
			table.set(row.id, {
				...row,
				status: 'Verified',
				resolution: 'Moderator'
			});
		});
		const letIn = createMember();
		await guardJoiningMember(letIn, now);
		expect(letIn.roles.add).not.toHaveBeenCalled();
	});

	test('GIVEN several rules THEN their roles and alerts all run', async () => {
		configure([
			createRule({ id: '1', ...young, roleId: '100', alertChannelId: '500' }),
			createRule({ id: '2', defaultAvatar: true, roleId: '200' })
		]);
		const member = createMember();

		await guardJoiningMember(member, now);

		expect(member.roles.add).toHaveBeenCalledTimes(2);
		expect(createMessage).toHaveBeenCalledWith('500', expect.objectContaining({ allowed_mentions: { parse: [] } }));
		expect(readLog()).toMatchObject({ roles: ['100', '200'], alerts: ['500'], directMessage: 'None' });
	});

	test('GIVEN an allowed role the member gets back from the sticky roles THEN they are let through, the stages included', async () => {
		configure([createRule({ ...young, hardAction: 'Ban' })], { verificationAllowedRoles: ['700'] }, [everyone]);
		stickyRoles = ['700'];

		expect(await guardJoiningMember(createMember(), now)).toBeNull();
		expect(ModerationActions.ban.apply).not.toHaveBeenCalled();
		expect(rows()).toEqual([]);
	});

	test('GIVEN the module off, or no rule that matches THEN nothing is done', async () => {
		configure([createRule({ ...young, hardAction: 'Ban' })], { verificationEnabled: false });
		expect(await guardJoiningMember(createMember(), now)).toBeNull();

		configure([createRule({ accountAgeMax: 60, hardAction: 'Ban' })]);
		expect(await guardJoiningMember(createMember(), now)).toBeNull();
		expect(sendVerificationLog).not.toHaveBeenCalled();
	});
});
