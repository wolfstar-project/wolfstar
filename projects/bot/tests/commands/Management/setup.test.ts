import { messageText } from '../../mocks/status';
import { hasGuildSettings } from '#lib/database';
import { removeSetupCommand } from '#lib/guild-setup/command';
import { openSetupDraft, renderSetup } from '#lib/guild-setup/session';
import { UserCommand } from '#root/commands/Management/setup';

vi.mock('#lib/database', () => ({ hasGuildSettings: vi.fn() }));
vi.mock('#lib/guild-setup/command', () => ({ removeSetupCommand: vi.fn(async () => true), withdrawSetupCommand: vi.fn() }));
vi.mock('#lib/guild-setup/session', () => ({
	openSetupDraft: vi.fn(async () => ({ id: 'draft' })),
	renderSetup: vi.fn(async () => ({ components: [] }))
}));
vi.mock('#lib/structures/commands/permissions', () => ({ RequiresServerSettingsManagement: () => () => undefined }));
vi.mock('#lib/structures/commands/utils', () => ({ createTranslator: () => (key: string) => key }));
vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolfstar/plugin-i18next')>()),
	getSupportedUserLanguageT: vi.fn(() => (key: string) => key)
}));

const GuildId = '268792781713965056';
const UserId = '268792781713965057';

describe('/setup', () => {
	const update = vi.fn(async (data: unknown) => data);

	function run(logger = { warn: vi.fn() }) {
		const interaction = { guildId: GuildId, user: { id: UserId }, defer: vi.fn(async () => ({ update })) };
		return UserCommand.prototype.chatInputRun.call({ container: { logger } } as never, interaction as never);
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(hasGuildSettings).mockResolvedValue(false);
	});

	test('GIVEN a server that is not set up THEN the setup opens', async () => {
		await run();

		expect(openSetupDraft).toHaveBeenCalledWith(GuildId, UserId);
		expect(renderSetup).toHaveBeenCalled();
		expect(removeSetupCommand).not.toHaveBeenCalled();
	});

	test('GIVEN a server set up on the dashboard THEN the command is removed and the setup does not open', async () => {
		vi.mocked(hasGuildSettings).mockResolvedValue(true);

		await run();

		expect(removeSetupCommand).toHaveBeenCalledWith(GuildId);
		expect(openSetupDraft).not.toHaveBeenCalled();
		expect(messageText(update.mock.calls.at(-1)![0])).toContain('commands/setup:alreadySetUp');
	});

	test('GIVEN a command that cannot be removed THEN it is logged and the server is still told', async () => {
		vi.mocked(hasGuildSettings).mockResolvedValue(true);
		vi.mocked(removeSetupCommand).mockRejectedValueOnce(new Error('boom'));
		const logger = { warn: vi.fn() };

		await run(logger);

		expect(logger.warn).toHaveBeenCalled();
		expect(messageText(update.mock.calls.at(-1)![0])).toContain('commands/setup:alreadySetUp');
	});
});
