import type { Collection } from '@discordjs/collection';
import type { ApplicationCommandRegistry } from '@wolfstar/http-framework';

/**
 * Why one command could not be written to Discord: its name (`null` when the failure was not about one command, such as
 * a refusal to list the deployed ones), the scope, and what Discord or the network answered.
 */
export interface CommandSyncFailure {
	/** The name of the command Discord refused, read from the body of the request. */
	readonly command: string | null;
	/** `global`, or the ID of the guild the command is restricted to. */
	readonly scope: string;
	/** The HTTP status Discord answered, when it did. */
	readonly status: number | null;
	/** The JSON error code of Discord (`50035`, `30032`…), when it sent one. */
	readonly code: number | string | null;
	/** What went wrong: the message of the error that has no further cause. */
	readonly message: string;
}

/**
 * The part of the registry {@linkcode syncCommandsKeepingGoing} uses, so a test can stand in for it.
 */
export interface SyncableRegistry<Command extends { name: string }> {
	sync(options?: ApplicationCommandRegistry.SyncOptions): Promise<ApplicationCommandRegistry.SyncResult>;
	getLoadedGlobalCommands(): Array<Command>;
	getLoadedGuildCommands(): Collection<string, Array<Command>>;
}

/**
 * The most times the registry is asked again after a failure. Each time leaves out the commands that failed, so the
 * loop ends sooner: it is the bound for a Discord that fails in a new way every time.
 */
const MaximumAttempts = 60;

const ScopePattern = /in (?:global scope|guild (\d+))/;

interface DiscordErrorLike {
	readonly message: string;
	readonly code?: unknown;
	readonly status?: unknown;
	readonly requestBody?: { readonly json?: unknown };
	readonly cause?: unknown;
	readonly errors?: unknown;
}

function isErrorLike(value: unknown): value is DiscordErrorLike {
	return typeof value === 'object' && value !== null && typeof (value as { message?: unknown }).message === 'string';
}

function readCommandName(error: DiscordErrorLike): string | null {
	const body = error.requestBody?.json;
	if (typeof body !== 'object' || body === null) {
		return null;
	}
	const { name } = body as { name?: unknown };
	return typeof name === 'string' ? name : null;
}

/**
 * Follows the `cause` chain to the error that has none, which is the one with the Discord error and the request.
 */
function findRootCause(error: DiscordErrorLike): DiscordErrorLike {
	let current = error;
	// A chain of causes is short, the bound only keeps a cycle from looping forever:
	for (let depth = 0; depth < 10 && isErrorLike(current.cause); depth++) {
		current = current.cause;
	}
	return current;
}

/**
 * Turns what the registry threw into one failure for each command (or scope) that failed: the `AggregateError` of the
 * scopes is opened, and so is the `cause` of each, which the logger would otherwise leave out.
 *
 * @param error - What `registry.sync()` threw.
 * @returns The failures, empty for a value that is not an error.
 */
export function describeCommandSyncFailures(error: unknown): Array<CommandSyncFailure> {
	if (!isErrorLike(error)) {
		return [];
	}

	if (Array.isArray(error.errors)) {
		return error.errors.flatMap((inner: unknown) => describeCommandSyncFailures(inner));
	}

	const scope = ScopePattern.exec(error.message)?.[1] ?? 'global';
	const root = findRootCause(error);
	const status = typeof root.status === 'number' ? root.status : null;
	const code = typeof root.code === 'number' || typeof root.code === 'string' ? root.code : null;
	return [{ command: readCommandName(root), scope, status, code, message: root.message }];
}

function formatFailure(failure: CommandSyncFailure): string {
	const target = failure.command === null ? `the ${failure.scope} scope` : `/${failure.command} (${failure.scope})`;
	const details = [failure.status === null ? null : `HTTP ${failure.status}`, failure.code === null ? null : `code ${failure.code}`]
		.filter((part) => part !== null)
		.join(', ');
	return `${target}${details ? ` [${details}]` : ''}: ${failure.message.replaceAll('\n', ' ')}`;
}

/**
 * Writes the loaded commands to Discord, and keeps going when one is refused.
 *
 * @remarks
 *
 * `registry.sync()` stops a scope at its first failing command, so the commands after it never reach Discord: one
 * command that is too large kept every command after it in the list from being created. This asks again without the
 * commands that failed, which are the only ones Discord refused, until the others are written (the ones already written
 * compare equal and cost no request). The registry is put back as it was afterwards, and what failed is returned instead
 * of thrown, with the cause of each, for the caller to log.
 *
 * @param registry - The registry of the client.
 * @param options - The options of `registry.sync()`.
 * @returns The failures, empty when every command was written.
 */
export async function syncCommandsKeepingGoing<Command extends { name: string }>(
	registry: SyncableRegistry<Command>,
	options: ApplicationCommandRegistry.SyncOptions = {}
): Promise<Array<CommandSyncFailure>> {
	const skipped = new Set<string>();
	const failures: Array<CommandSyncFailure> = [];
	const getGlobal = registry.getLoadedGlobalCommands.bind(registry);
	const getGuilds = registry.getLoadedGuildCommands.bind(registry);

	registry.getLoadedGlobalCommands = () => getGlobal().filter((command) => !skipped.has(`global:${command.name}`));
	registry.getLoadedGuildCommands = () =>
		getGuilds().mapValues((commands, guildId) => commands.filter((command) => !skipped.has(`${guildId}:${command.name}`)));

	try {
		for (let attempt = 0; attempt < MaximumAttempts; attempt++) {
			try {
				await registry.sync(options);
				break;
			} catch (error) {
				const found = describeCommandSyncFailures(error);
				failures.push(...found);

				// Asking again is only worth it when a command was refused: the same one is left out next time.
				const left = found.filter((failure) => failure.command !== null && !skipped.has(`${failure.scope}:${failure.command}`));
				for (const failure of left) {
					skipped.add(`${failure.scope}:${failure.command}`);
				}
				if (left.length === 0) {
					break;
				}
			}
		}
	} finally {
		registry.getLoadedGlobalCommands = getGlobal;
		registry.getLoadedGuildCommands = getGuilds;
	}

	return failures;
}

/**
 * The lines to log for the failures of a registration, one for each, then how many commands were left unregistered.
 */
export function formatCommandSyncFailures(failures: ReadonlyArray<CommandSyncFailure>): Array<string> {
	return failures.map((failure) => `[Commands] Could not register ${formatFailure(failure)}`);
}
