import { writeSettings } from '#lib/database';
import { applySetup, findSetupChannelProblem } from '#lib/guild-setup/apply';
import { createSetupDraft, type SetupDraft } from '#lib/guild-setup/draft';
import { getOnboardingChannelProblem } from '#lib/onboarding/discord';
import { getDefaultGuildSettings, type ReadonlyGuildData } from 'wolfstar-database';

vi.mock('#lib/database', () => ({ writeSettings: vi.fn(async () => undefined) }));
vi.mock('#lib/onboarding/discord', () => ({ getOnboardingChannelProblem: vi.fn(async () => null) }));

const Guild = '268792781713965056';
const Administrator = '268792781713965057';
const ModerationLog = '268792781713965058';
const Thread = '268792781713965059';
const OtherChannel = '268792781713965060';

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

	test('GIVEN a draft THEN it is written as the administrator', async () => {
		await applySetup(Guild, Administrator, draft({ moderationChannel: ModerationLog }));
		expect(vi.mocked(writeSettings).mock.calls[0]!.slice(0, 1)).toEqual([Guild]);
		expect(vi.mocked(writeSettings).mock.calls[0]![2]).toBe(Administrator);
	});
});
