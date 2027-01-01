import { writeSettingsTransaction } from '#lib/database';
import { applySetup, findSetupChannelProblem } from '#lib/guild-setup/apply';
import { createSetupDraft, type SetupDraft } from '#lib/guild-setup/draft';
import { getVerificationChannelProblem } from '#lib/verification/message';
import { container } from '@wolfstar/http-framework';
import { getDefaultGuildSettings, type ReadonlyGuildData } from 'wolfstar-database';

// A transaction holds the settings the server has, as the real one does under its lock, and keeps what is written to it:
const current = vi.hoisted(() => ({ settings: undefined as unknown, changes: undefined as unknown, audited: undefined as unknown, disposed: 0 }));
vi.mock('#lib/database', () => ({
	writeSettingsTransaction: vi.fn(async () => {
		const trx = {
			settings: current.settings,
			write: vi.fn((data: unknown) => {
				current.changes = data;
				return trx;
			}),
			submitWithAudit: vi.fn(async (actorId: string) => void (current.audited = actorId)),
			[Symbol.dispose]: () => void current.disposed++
		};
		return trx;
	})
}));
vi.mock('#lib/verification/message', () => ({ getVerificationChannelProblem: vi.fn(async () => null) }));

const Guild = '268792781713965056';
const Administrator = '268792781713965057';
const ModerationLog = '268792781713965058';
const Thread = '268792781713965059';
const OtherChannel = '268792781713965060';
const Owner = '268792781713965061';
const StaffRole = '268792781713965062';
const OtherRole = '268792781713965063';
const ModerationRole = '268792781713965064';
const MutedRole = '268792781713965065';

function settings(overrides: Partial<ReadonlyGuildData> = {}): ReadonlyGuildData {
	return { ...getDefaultGuildSettings(), id: Guild, ...overrides } as ReadonlyGuildData;
}

function draft(overrides: Partial<SetupDraft> = {}): SetupDraft {
	return { ...createSetupDraft(settings({ modulesModeration: true, modulesAutomod: true, modulesLogs: true }), true), ...overrides };
}

describe('checking and writing what the setup chose', () => {
	beforeEach(() => {
		vi.mocked(getVerificationChannelProblem).mockReset().mockResolvedValue(null);
	});

	test('GIVEN the channels of the modules that are on THEN each one is checked once', async () => {
		await findSetupChannelProblem(Guild, draft({ moderationChannel: ModerationLog, automodChannel: ModerationLog, eventsChannel: OtherChannel }));
		expect(vi.mocked(getVerificationChannelProblem).mock.calls.map(([, channelId]) => channelId)).toEqual([ModerationLog, OtherChannel]);
	});

	test('GIVEN a module that is off THEN its channel is not checked', async () => {
		const value = draft({ moderationChannel: ModerationLog });
		await findSetupChannelProblem(Guild, { ...value, modules: { ...value.modules, modulesModeration: false } });
		expect(getVerificationChannelProblem).not.toHaveBeenCalled();
	});

	test('GIVEN an event log channel the server already had, even a thread THEN it is not checked', async () => {
		const value = createSetupDraft(settings({ modulesLogs: true, logsMemberAdd: Thread }), true);
		await findSetupChannelProblem(Guild, value);
		expect(getVerificationChannelProblem).not.toHaveBeenCalled();
	});

	test('GIVEN an event log channel the setup changes THEN it is checked', async () => {
		const value = createSetupDraft(settings({ modulesLogs: true, logsMemberAdd: Thread }), true);
		await findSetupChannelProblem(Guild, { ...value, eventsChannel: OtherChannel });
		expect(getVerificationChannelProblem).toHaveBeenCalledWith(Guild, OtherChannel);
	});

	test('GIVEN log channels the server already had THEN they are not checked, only the ones the setup changes', async () => {
		const value = createSetupDraft(
			settings({ modulesModeration: true, modulesAutomod: true, moderationChannel: ModerationLog, automodChannel: Thread }),
			true
		);
		await findSetupChannelProblem(Guild, value);
		expect(getVerificationChannelProblem).not.toHaveBeenCalled();

		await findSetupChannelProblem(Guild, { ...value, automodChannel: OtherChannel });
		expect(vi.mocked(getVerificationChannelProblem).mock.calls.map(([, channelId]) => channelId)).toEqual([OtherChannel]);
	});

	test('GIVEN a channel the bot cannot post in THEN it is the problem that is returned', async () => {
		const problem = { code: 'MissingPermissions', missing: ['SendMessages'] } as const;
		vi.mocked(getVerificationChannelProblem).mockResolvedValue(problem);
		expect(await findSetupChannelProblem(Guild, draft({ moderationChannel: ModerationLog }))).toEqual({ channelId: ModerationLog, problem });
	});
});

// The roles the server has, as the gateway client lists them:
let existing: string[] = [];
const gateway = (fetch: () => Promise<{ ownerId: string }> = async () => ({ ownerId: Owner })) => ({
	guilds: { fetch },
	roles: { fetchAll: vi.fn(async () => existing.map((id) => ({ id }))) }
});

describe('writing what the setup chose', () => {
	let previous: unknown;

	beforeAll(() => {
		previous = (container as any).gatewayClient;
		Object.assign(container, { gatewayClient: gateway() });
	});

	afterAll(() => {
		Object.assign(container, { gatewayClient: previous });
	});

	beforeEach(() => {
		vi.mocked(writeSettingsTransaction).mockClear();
		current.settings = settings();
		current.changes = undefined;
		current.audited = undefined;
		current.disposed = 0;
		Object.assign(container, { gatewayClient: gateway() });
		existing = [StaffRole, OtherRole, ModerationRole, MutedRole];
	});

	const manager = (overrides: Record<string, unknown> = {}) => ({
		guildId: Guild,
		userId: Administrator,
		roleIds: [StaffRole],
		manageGuild: true,
		...overrides
	});
	const choosing = (admin: string[]) => ({ ...draft(), seed: null, admin });

	test('GIVEN a draft THEN it is written as the administrator', async () => {
		expect(await applySetup(manager(), draft({ moderationChannel: ModerationLog }))).toBeNull();
		expect(vi.mocked(writeSettingsTransaction).mock.calls[0]![0]).toBe(Guild);
		expect(current.audited).toBe(Administrator);
		expect(current.changes).toMatchObject({ moderationChannel: ModerationLog });
		expect(current.disposed).toBe(1);
	});

	test('GIVEN a draft that leaves the administrator roles alone THEN no access check is made', async () => {
		const fetch = vi.fn(async () => ({ ownerId: Owner }));
		Object.assign(container, { gatewayClient: gateway(fetch) });
		expect(await applySetup(manager({ manageGuild: false }), choosing([]))).toBeNull();
		expect(fetch).not.toHaveBeenCalled();
	});

	test('GIVEN a member a dashboard rule lets in, who is no administrator, THEN the roles are refused and nothing is written', async () => {
		expect(await applySetup(manager({ manageGuild: false }), choosing([OtherRole]))).toBe('not-administrator');
		expect(current.changes).toBeUndefined();
		expect(current.audited).toBeUndefined();
		expect(current.disposed).toBe(1);
	});

	test('GIVEN the owner THEN any roles are written', async () => {
		expect(await applySetup(manager({ userId: Owner, manageGuild: false }), choosing([OtherRole]))).toBeNull();
		expect(current.changes).toMatchObject({ rolesAdmin: [OtherRole] });
	});

	test('GIVEN an administrator who keeps a role they hold THEN the roles are written', async () => {
		expect(await applySetup(manager(), choosing([StaffRole]))).toBeNull();
		expect(current.changes).toMatchObject({ rolesAdmin: [StaffRole] });
	});

	test('GIVEN an administrator who picks only roles they do not hold THEN they would lock themselves out', async () => {
		expect(await applySetup(manager(), choosing([OtherRole]))).toBe('lockout');
		expect(current.changes).toBeUndefined();
		expect(current.audited).toBeUndefined();
		expect(current.disposed).toBe(1);
	});

	test('GIVEN a role that was deleted since it was picked THEN it is reported, and nothing is written', async () => {
		existing = [OtherRole];
		const value = { ...choosing([StaffRole, OtherRole]), moderator: [ModerationRole], muted: MutedRole };
		expect(await applySetup(manager(), value)).toEqual({ missingRoles: [StaffRole, ModerationRole, MutedRole] });
		expect(current.changes).toBeUndefined();
		expect(current.audited).toBeUndefined();
		expect(current.disposed).toBe(1);
	});

	test('GIVEN a draft that picked no roles THEN the roles of the server are not read', async () => {
		const fetchAll = vi.fn(async () => []);
		Object.assign(container, { gatewayClient: { ...gateway(), roles: { fetchAll } } });
		expect(await applySetup(manager(), draft({ moderationChannel: ModerationLog }))).toBeNull();
		expect(fetchAll).not.toHaveBeenCalled();
	});

	test('GIVEN an owner who demoted the administrator since the draft was made THEN the check reads the settings at write time', async () => {
		current.settings = settings({ rolesAdmin: [OtherRole] });
		expect(await applySetup(manager(), choosing([StaffRole]))).toBe('not-administrator');
		expect(current.changes).toBeUndefined();
		expect(current.audited).toBeUndefined();
		expect(current.disposed).toBe(1);
	});
});
