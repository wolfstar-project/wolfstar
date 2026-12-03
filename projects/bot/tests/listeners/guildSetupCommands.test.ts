import { hasGuildSettings } from '#lib/database';
import { addSetupCommand, removeSetupCommand } from '#lib/guild-setup/command';
import { UserListener } from '#root/listeners/guildSetupCommands';
import { container } from '@wolfstar/http-framework';

vi.mock('#lib/database', () => ({ hasGuildSettings: vi.fn() }));
vi.mock('#lib/guild-setup/command', () => ({ addSetupCommand: vi.fn(async () => true), removeSetupCommand: vi.fn(async () => true) }));

const SetUp = '268792781713965056';
const NotSetUp = '268792781713965057';

describe('syncing /setup of the servers the bot is already in', () => {
	let previous: unknown;
	let logger: { warn: ReturnType<typeof vi.fn> };

	function run(guilds: unknown) {
		Object.assign(container, { gatewayClient: { cache: { guilds } }, logger });
		return UserListener.prototype.run.call({ container });
	}

	beforeAll(() => {
		previous = { gatewayClient: (container as any).gatewayClient, logger: (container as any).logger };
	});

	afterAll(() => {
		Object.assign(container, previous);
	});

	beforeEach(() => {
		vi.clearAllMocks();
		logger = { warn: vi.fn() };
		vi.mocked(hasGuildSettings).mockImplementation(async (guild) => guild === SetUp);
	});

	test('GIVEN servers with and without settings THEN the command is removed from the first and added to the second', async () => {
		await run({ keys: async () => [SetUp, NotSetUp], values: async () => [], entries: async () => [] });

		expect(removeSetupCommand).toHaveBeenCalledWith(SetUp);
		expect(addSetupCommand).toHaveBeenCalledWith(NotSetUp);
		expect(addSetupCommand).toHaveBeenCalledTimes(1);
		expect(removeSetupCommand).toHaveBeenCalledTimes(1);
	});

	test('GIVEN a server that fails THEN it is logged and the next one is still synced', async () => {
		vi.mocked(removeSetupCommand).mockRejectedValueOnce(new Error('boom'));

		await run({ keys: async () => [SetUp, NotSetUp], values: async () => [], entries: async () => [] });

		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(addSetupCommand).toHaveBeenCalledWith(NotSetUp);
	});

	test('GIVEN a cache that cannot list its guilds THEN nothing is synced', async () => {
		await run({ get: async () => undefined });

		expect(hasGuildSettings).not.toHaveBeenCalled();
	});
});
