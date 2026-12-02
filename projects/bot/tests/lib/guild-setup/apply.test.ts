import { writeSettings } from '#lib/database';
import { applySetup, findSetupChannelProblem } from '#lib/guild-setup/apply';
import { createSetupDraft, type SetupDraft } from '#lib/guild-setup/draft';
import { getOnboardingChannelProblem } from '#lib/onboarding/discord';
import { container } from '@wolfstar/http-framework';
import { getDefaultGuildSettings, type ReadonlyGuildData } from 'wolfstar-database';

// A write runs what it is given on the settings the server has, as the real one does under its lock:
const current = vi.hoisted(() => ({ settings: undefined as unknown }));
vi.mock('#lib/database', () => ({
	writeSettings: vi.fn(async (_guild: string, data: unknown) => (typeof data === 'function' ? data(current.settings) : data))
}));
vi.mock('#lib/onboarding/discord', () => ({ getOnboardingChannelProblem: vi.fn(async () => null) }));

const Guild = '268792781713965056';
const Administrator = '268792781713965057';
const ModerationLog = '268792781713965058';
const Thread = '268792781713965059';
const OtherChannel = '268792781713965060';
const Owner = '268792781713965061';
const StaffRole = '268792781713965062';
const OtherRole = '268792781713965063';

function settings(overrides: Partial<ReadonlyGuildData> = {}): ReadonlyGuildData {
	return { ...getDefaultGuildSettings(), id: Guild, ...overrides } as ReadonlyGuildData;
}

function draft(overrides: Partial<SetupDraft> = {}): SetupDraft {
	return { ...createSetupDraft(settings({ modulesModeration: true, modulesAutomod: true, modulesLogs: true }), true), ...overrides };
}

describe('checking and writing what the setup chose', () => {
	beforeEach(() => {
		vi.mocked(getOnboardingChannelProblem).mockReset().mockResolvedValue(null);
		vi.mocked(writeSettings).mockClear();
	});

	test('GIVEN the channels of the modules that are on THEN each one is checked once', async () => {
		await findSetupChannelProblem(Guild, draft({ moderationChannel: ModerationLog, automodChannel: ModerationLog, eventsChannel: OtherChannel }));
		expect(vi.mocked(getOnboardingChannelProblem).mock.calls.map(([, channelId]) => channelId)).toEqual([ModerationLog, OtherChannel]);
	});

	test('GIVEN a module that is off THEN its channel is not checked', async () => {
		const value = draft({ moderationChannel: ModerationLog });
		await findSetupChannelProblem(Guild, { ...value, modules: { ...value.modules, modulesModeration: false } });
		expect(getOnboardingChannelProblem).not.toHaveBeenCalled();
	});

	test('GIVEN an event log channel the server already had, even a thread THEN it is not checked', async () => {
		const value = createSetupDraft(settings({ modulesLogs: true, logsMemberAdd: Thread }), true);
		await findSetupChannelProblem(Guild, value);
		expect(getOnboardingChannelProblem).not.toHaveBeenCalled();
	});

	test('GIVEN an event log channel the setup changes THEN it is checked', async () => {
		const value = createSetupDraft(settings({ modulesLogs: true, logsMemberAdd: Thread }), true);
		await findSetupChannelProblem(Guild, { ...value, eventsChannel: OtherChannel });
		expect(getOnboardingChannelProblem).toHaveBeenCalledWith(Guild, OtherChannel);
	});

	test('GIVEN log channels the server already had THEN they are not checked, only the ones the setup changes', async () => {
		const value = createSetupDraft(
			settings({ modulesModeration: true, modulesAutomod: true, moderationChannel: ModerationLog, automodChannel: Thread }),
			true
		);
		await findSetupChannelProblem(Guild, value);
		expect(getOnboardingChannelProblem).not.toHaveBeenCalled();

		await findSetupChannelProblem(Guild, { ...value, automodChannel: OtherChannel });
		expect(vi.mocked(getOnboardingChannelProblem).mock.calls.map(([, channelId]) => channelId)).toEqual([OtherChannel]);
	});

	test('GIVEN a channel the bot cannot post in THEN it is the problem that is returned', async () => {
		const problem = { code: 'MissingPermissions', missing: ['SendMessages'] } as const;
		vi.mocked(getOnboardingChannelProblem).mockResolvedValue(problem);
		expect(await findSetupChannelProblem(Guild, draft({ moderationChannel: ModerationLog }))).toEqual({ channelId: ModerationLog, problem });
	});
});

describe('writing what the setup chose', () => {
	let previous: unknown;

	beforeAll(() => {
		previous = (container as any).gatewayClient;
		Object.assign(container, { gatewayClient: { guilds: { fetch: async () => ({ ownerId: Owner }) } } });
	});

	afterAll(() => {
		Object.assign(container, { gatewayClient: previous });
	});

	beforeEach(() => {
		vi.mocked(writeSettings).mockClear();
		current.settings = settings();
	});

	const manager = (overrides: Record<string, unknown> = {}) => ({
		guildId: Guild,
		userId: Administrator,
		roleIds: [StaffRole],
		manageGuild: true,
		...overrides
	});
	const choosing = (admin: string[]) => ({ ...draft(), seed: null, admin });
	const written = () => vi.mocked(writeSettings).mock.results[0]!.value as Promise<Record<string, unknown>>;

	test('GIVEN a draft THEN it is written as the administrator', async () => {
		expect(await applySetup(manager(), draft({ moderationChannel: ModerationLog }))).toBeNull();
		expect(vi.mocked(writeSettings).mock.calls[0]![0]).toBe(Guild);
		expect(vi.mocked(writeSettings).mock.calls[0]![2]).toBe(Administrator);
		expect(await written()).toMatchObject({ moderationChannel: ModerationLog });
	});

	test('GIVEN a draft that leaves the administrator roles alone THEN no access check is made', async () => {
		const fetch = vi.fn(async () => ({ ownerId: Owner }));
		Object.assign(container, { gatewayClient: { guilds: { fetch } } });
		expect(await applySetup(manager({ manageGuild: false }), choosing([]))).toBeNull();
		expect(fetch).not.toHaveBeenCalled();
	});

	test('GIVEN a member a dashboard rule lets in, who is no administrator, THEN the roles are refused and nothing is written', async () => {
		expect(await applySetup(manager({ manageGuild: false }), choosing([OtherRole]))).toBe('not-administrator');
		expect(await written()).toEqual({});
	});

	test('GIVEN the owner THEN any roles are written', async () => {
		expect(await applySetup(manager({ userId: Owner, manageGuild: false }), choosing([OtherRole]))).toBeNull();
		expect(await written()).toMatchObject({ rolesAdmin: [OtherRole] });
	});

	test('GIVEN an administrator who keeps a role they hold THEN the roles are written', async () => {
		expect(await applySetup(manager(), choosing([StaffRole]))).toBeNull();
		expect(await written()).toMatchObject({ rolesAdmin: [StaffRole] });
	});

	test('GIVEN an administrator who picks only roles they do not hold THEN they would lock themselves out', async () => {
		expect(await applySetup(manager(), choosing([OtherRole]))).toBe('lockout');
		expect(await written()).toEqual({});
	});

	test('GIVEN an owner who demoted the administrator since the draft was made THEN the check reads the settings at write time', async () => {
		current.settings = settings({ rolesAdmin: [OtherRole] });
		expect(await applySetup(manager(), choosing([StaffRole]))).toBe('not-administrator');
		expect(await written()).toEqual({});
	});
});
