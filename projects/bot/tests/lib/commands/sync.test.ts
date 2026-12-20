import { describeCommandSyncFailures, formatCommandSyncFailures, syncCommandsKeepingGoing } from '#lib/commands/sync';
import { Collection } from '@discordjs/collection';

/**
 * What `@discordjs/rest` throws when Discord refuses a command: the body of the request holds its name.
 */
function makeDiscordError(command: string, message: string, code = 50_035) {
	return Object.assign(new Error(message), { code, status: 400, requestBody: { json: { name: command } } });
}

function makeScopeError(scope: string, cause: unknown) {
	return new Error(`Failed to synchronize commands in ${scope}`, { cause });
}

type Command = { name: string };

/**
 * A registry that refuses the commands named in `refused` the way the framework does: it stops a scope at the first one it
 * writes, and writes the ones before it.
 */
function makeRegistry(global: Array<string>, refused: Record<string, string>, guilds: Record<string, Array<string>> = {}) {
	const written: Array<string> = [];
	const registry = {
		getLoadedGlobalCommands: () => global.map((name): Command => ({ name })),
		getLoadedGuildCommands: () => new Collection(Object.entries(guilds).map(([id, names]) => [id, names.map((name): Command => ({ name }))])),
		sync: async () => {
			const errors: Array<Error> = [];
			for (const [scope, commands] of [
				['global scope', registry.getLoadedGlobalCommands()],
				...[...registry.getLoadedGuildCommands()].map(([id, list]) => [`guild ${id}`, list] as const)
			] as const) {
				for (const command of commands) {
					if (command.name in refused) {
						errors.push(makeScopeError(scope, makeDiscordError(command.name, refused[command.name]!)));
						break;
					}
					written.push(`${scope}:${command.name}`);
				}
			}
			if (errors.length > 0) {
				throw new AggregateError(errors, 'Command synchronization failed in one or more scopes');
			}
			return { created: 0, updated: 0, removed: 0, unchanged: 0 };
		}
	};
	return { registry, written };
}

describe('describeCommandSyncFailures', () => {
	test('GIVEN an AggregateError of scopes THEN each failure has the command, the status and the code of Discord', () => {
		const error = new AggregateError(
			[makeScopeError('global scope', makeDiscordError('prune', '0[APPLICATION_COMMAND_TOO_LARGE]: Command exceeds maximum size (8000)'))],
			'Command synchronization failed in one or more scopes'
		);

		expect(describeCommandSyncFailures(error)).toEqual([
			{
				command: 'prune',
				scope: 'global',
				status: 400,
				code: 50_035,
				message: '0[APPLICATION_COMMAND_TOO_LARGE]: Command exceeds maximum size (8000)'
			}
		]);
	});

	test('GIVEN a guild scope THEN the failure names the guild', () => {
		const error = new AggregateError([makeScopeError('guild 123456789012345678', makeDiscordError('setup', 'nope'))], 'x');

		expect(describeCommandSyncFailures(error)).toMatchObject([{ command: 'setup', scope: '123456789012345678' }]);
	});

	test('GIVEN an error that is not about a command THEN the command is null and the message is kept', () => {
		const error = new AggregateError([makeScopeError('global scope', new Error('fetch failed'))], 'x');

		expect(describeCommandSyncFailures(error)).toEqual([{ command: null, scope: 'global', status: null, code: null, message: 'fetch failed' }]);
	});

	test('GIVEN something that is not an error THEN there are no failures', () => {
		expect(describeCommandSyncFailures('boom')).toEqual([]);
	});
});

describe('syncCommandsKeepingGoing', () => {
	test('GIVEN no refusal THEN every command is written and nothing fails', async () => {
		const { registry, written } = makeRegistry(['a', 'b'], {});

		await expect(syncCommandsKeepingGoing(registry)).resolves.toEqual([]);
		expect(written).toEqual(['global scope:a', 'global scope:b']);
	});

	test('GIVEN a command Discord refuses THEN the commands after it are still written and the failure is returned', async () => {
		const { registry, written } = makeRegistry(['a', 'prune', 'antiraid', 'z'], { prune: 'too large' });

		const failures = await syncCommandsKeepingGoing(registry);

		expect(failures).toMatchObject([{ command: 'prune', scope: 'global', message: 'too large' }]);
		expect(written).toContain('global scope:antiraid');
		expect(written).toContain('global scope:z');
		expect(written).not.toContain('global scope:prune');
	});

	test('GIVEN several refusals in a guild and in the global scope THEN each one is reported once', async () => {
		const { registry, written } = makeRegistry(['a', 'bad1', 'b', 'bad2', 'c'], { bad1: 'one', bad2: 'two' }, { '42': ['g', 'bad1', 'h'] });

		const failures = await syncCommandsKeepingGoing(registry);

		expect(failures.map((failure) => `${failure.scope}:${failure.command}`).toSorted()).toEqual(['42:bad1', 'global:bad1', 'global:bad2']);
		expect(written).toEqual(expect.arrayContaining(['global scope:c', 'guild 42:h']));
	});

	test('GIVEN a failure that names no command THEN it is returned and the registry is not asked again', async () => {
		const sync = vi.fn().mockRejectedValue(new AggregateError([makeScopeError('global scope', new Error('offline'))], 'x'));
		const registry = {
			sync,
			getLoadedGlobalCommands: (): Array<Command> => [],
			getLoadedGuildCommands: () => new Collection<string, Array<Command>>()
		};

		const failures = await syncCommandsKeepingGoing(registry);

		expect(failures).toMatchObject([{ command: null, message: 'offline' }]);
		expect(sync).toHaveBeenCalledTimes(1);
	});

	test('GIVEN a refusal THEN the registry gives every command again afterwards', async () => {
		const { registry } = makeRegistry(['a', 'bad'], { bad: 'no' });

		await syncCommandsKeepingGoing(registry);

		expect(registry.getLoadedGlobalCommands().map((command) => command.name)).toEqual(['a', 'bad']);
	});
});

describe('formatCommandSyncFailures', () => {
	test('GIVEN a failure THEN the line names the command, the scope, the status and the code', () => {
		const lines = formatCommandSyncFailures([{ command: 'prune', scope: 'global', status: 400, code: 50_035, message: 'too large' }]);

		expect(lines).toEqual(['[Commands] Could not register /prune (global) [HTTP 400, code 50035]: too large']);
	});

	test('GIVEN a failure with no command THEN the line names the scope', () => {
		const lines = formatCommandSyncFailures([{ command: null, scope: 'global', status: null, code: null, message: 'offline' }]);

		expect(lines).toEqual(['[Commands] Could not register the global scope: offline']);
	});
});
