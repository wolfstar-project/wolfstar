import { addSetupCommand, removeSetupCommand, withdrawSetupCommand } from '#lib/guild-setup/command';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import type { ApplicationCommandRegistry, Command } from '@wolfstar/http-framework';
import { ApplicationIntegrationType, InteractionContextType, RESTJSONErrorCodes } from 'discord-api-types/v10';

const ApplicationId = '266624760782258186';
const GuildId = '268792781713965056';

const SetupBody = {
	type: 1,
	name: 'setup',
	description: 'Set WolfStar up in the server.',
	default_member_permissions: '32',
	contexts: [InteractionContextType.Guild],
	integration_types: [ApplicationIntegrationType.GuildInstall]
};

function missingAccess() {
	return new DiscordAPIError(
		{ code: RESTJSONErrorCodes.MissingAccess, message: 'Missing Access' },
		RESTJSONErrorCodes.MissingAccess,
		403,
		'GET',
		'',
		{}
	);
}

/**
 * A registry holding one command, as the framework keeps it: by its class, with the JSON it registered.
 */
function registryWith(command: object) {
	const entries = new Map<object, { toJSON: () => object[] }>([[command, { toJSON: () => [SetupBody] }]]);
	return {
		entries,
		registry: {
			get: (target: object) => entries.get(target) ?? null,
			delete: (target: object) => entries.delete(target)
		} as unknown as ApplicationCommandRegistry
	};
}

describe('the setup command of a server', () => {
	const createGuildCommand = vi.fn();
	const getGuildCommands = vi.fn();
	const deleteGuildCommand = vi.fn();
	let previous: unknown;

	beforeAll(() => {
		previous = (container as any).gatewayClient;
		Object.assign(container, { gatewayClient: { api: { applicationCommands: { createGuildCommand, getGuildCommands, deleteGuildCommand } } } });
	});

	afterAll(() => {
		Object.assign(container, { gatewayClient: previous });
	});

	beforeEach(() => {
		createGuildCommand.mockReset().mockResolvedValue({ id: '1', ...SetupBody });
		getGuildCommands.mockReset().mockResolvedValue([]);
		deleteGuildCommand.mockReset().mockResolvedValue(undefined);
	});

	test('GIVEN the loaded command WHEN it is withdrawn THEN it leaves the registry, so the global sync does not write it', () => {
		const command = {} as unknown as typeof Command;
		const { entries, registry } = registryWith(command);

		withdrawSetupCommand(registry, command);

		expect(entries.has(command)).toBe(false);
	});

	test('GIVEN a withdrawn command WHEN a server gets it THEN it is created there without the fields Discord refuses on a server, and its ID is returned', async () => {
		const command = {} as unknown as typeof Command;
		withdrawSetupCommand(registryWith(command).registry, command);

		expect(await addSetupCommand(GuildId, ApplicationId)).toBe('1');

		expect(createGuildCommand).toHaveBeenCalledWith(ApplicationId, GuildId, {
			type: 1,
			name: 'setup',
			description: 'Set WolfStar up in the server.',
			default_member_permissions: '32'
		});
	});

	test('GIVEN a server the bot left WHEN it gets the command THEN nothing is thrown and it is not added', async () => {
		createGuildCommand.mockRejectedValue(missingAccess());

		expect(await addSetupCommand(GuildId, ApplicationId)).toBeNull();
	});

	test('GIVEN a server with the command WHEN it is set up THEN only /setup is removed', async () => {
		getGuildCommands.mockResolvedValue([
			{ id: '10', name: 'other' },
			{ id: '11', name: 'setup' }
		]);

		expect(await removeSetupCommand(GuildId, ApplicationId)).toBe(true);

		expect(deleteGuildCommand).toHaveBeenCalledTimes(1);
		expect(deleteGuildCommand).toHaveBeenCalledWith(ApplicationId, GuildId, '11');
	});

	test('GIVEN a server without the command WHEN it is set up THEN nothing is deleted', async () => {
		expect(await removeSetupCommand(GuildId, ApplicationId)).toBe(false);
		expect(deleteGuildCommand).not.toHaveBeenCalled();
	});

	test('GIVEN a server the bot left WHEN it is set up THEN nothing is thrown', async () => {
		getGuildCommands.mockRejectedValue(missingAccess());

		expect(await removeSetupCommand(GuildId, ApplicationId)).toBe(false);
		expect(deleteGuildCommand).not.toHaveBeenCalled();
	});
});
