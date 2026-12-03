import { resolveOnErrorCodes } from '#common';
import { container } from '@wolfstar/http-framework';
import type { ApplicationCommandRegistry, Command } from '@wolfstar/http-framework';
import { RESTJSONErrorCodes, type RESTPostAPIChatInputApplicationCommandsJSONBody, type Snowflake } from 'discord-api-types/v10';

/**
 * The name of the setup command, which only the servers the bot has not been set up on have.
 */
export const SetupCommandName = 'setup';

/**
 * The codes of a server the bot is no longer in, which has no command to add or remove.
 */
const GoneCodes = [RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.UnknownGuild] as const;

let setupCommandBody: RESTPostAPIChatInputApplicationCommandsJSONBody | null = null;

/**
 * Takes the setup command out of the commands the framework writes to Discord, and keeps what it registered.
 *
 * @remarks The framework writes every command it has loaded as a global one when the bot starts, and a server can only
 * have `/setup` as a command of its own: the bot adds it when it offers the setup and removes it once the setup is saved.
 * The command keeps its router, which the framework built from the entry when it constructed it, so it still answers.
 * Its entry leaves the registry, so the commands menu, `GET /commands` and `stars codegen` do not list it.
 */
export function withdrawSetupCommand(registry: ApplicationCommandRegistry, command: typeof Command<Command.Options>): void {
	const entry = registry.get(command);
	if (entry === null) return;

	const body = entry.toJSON().find((data) => data.name === SetupCommandName);
	if (body !== undefined) setupCommandBody = body as RESTPostAPIChatInputApplicationCommandsJSONBody;
	registry.delete(command);
}

/**
 * The body of `/setup` as a command of one server: Discord refuses the contexts and the integration types there.
 */
function getGuildCommandBody(): RESTPostAPIChatInputApplicationCommandsJSONBody | null {
	if (setupCommandBody === null) return null;
	const { contexts: _contexts, integration_types: _integrationTypes, dm_permission: _dmPermission, ...body } = setupCommandBody;
	return body;
}

/**
 * Adds `/setup` to a server. Discord replaces a command of the same name, so adding it again changes nothing.
 *
 * @returns The ID of the command in the server, to mention it, or `null` when the server does not have it.
 */
export async function addSetupCommand(guildId: Snowflake, applicationId: Snowflake = process.env.CLIENT_ID): Promise<Snowflake | null> {
	const body = getGuildCommandBody();
	if (body === null) {
		container.logger.warn(`[Setup] Could not add /setup to ${guildId}: the command is not loaded`);
		return null;
	}

	const created = await resolveOnErrorCodes(
		container.gatewayClient.api.applicationCommands.createGuildCommand(applicationId, guildId, body),
		...GoneCodes
	);
	container.logger.debug(`[Setup] ${created === null ? 'Could not add' : 'Added'} /setup to ${guildId}`);
	return created?.id ?? null;
}

/**
 * Removes `/setup` from a server, once it is set up: the settings menu and the dashboard change it from then on.
 *
 * @returns Whether the server had the command.
 */
export async function removeSetupCommand(guildId: Snowflake, applicationId: Snowflake = process.env.CLIENT_ID): Promise<boolean> {
	const { applicationCommands } = container.gatewayClient.api;
	const commands = await resolveOnErrorCodes(applicationCommands.getGuildCommands(applicationId, guildId), ...GoneCodes);
	const setup = commands?.find((command) => command.name === SetupCommandName);
	if (setup === undefined) return false;

	await resolveOnErrorCodes(
		applicationCommands.deleteGuildCommand(applicationId, guildId, setup.id),
		...GoneCodes,
		RESTJSONErrorCodes.UnknownApplicationCommand
	);
	container.logger.debug(`[Setup] Removed /setup from ${guildId}`);
	return true;
}
