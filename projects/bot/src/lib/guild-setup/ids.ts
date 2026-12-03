import { decodeCustomIdContent, encodeCustomId } from '@wolfstar/http-framework-utilities';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * The name of the interaction handler of the setup, which is also the first part of its custom IDs.
 */
const GuildSetupHandlerName = 'guildSetup';

/**
 * What a component of the setup does:
 * - `start`: the button of the message the bot posts when it joins (the ID carries the guild).
 * - `section`: opens the section selected in the menu.
 * - `refresh`: shows the current section and choices again.
 * - `goto`: jumps to the step in `extra`, from the review.
 * - `toggle`: flips the module in `extra`.
 * - `channel`: sets the channel `extra` names (`moderation`, `automod` or `events`) from the select menu.
 * - `roles`: sets the roles `extra` names (`admin`, `moderator` or `muted`) from the select menu.
 * - `language`: sets the language from the select menu.
 * - `finish`: writes the settings.
 * - `cancel`: leaves the setup.
 */
const GuildSetupVerbs = ['start', 'section', 'refresh', 'goto', 'toggle', 'channel', 'roles', 'language', 'finish', 'cancel'] as const;

export type GuildSetupVerb = (typeof GuildSetupVerbs)[number];

export interface GuildSetupAction {
	/** The administrator who opened the setup, the only one that can use it. For `start` it is the guild. */
	readonly sessionId: Snowflake;
	readonly verb: GuildSetupVerb;
	/** What else the verb needs, `''` for nothing. */
	readonly extra: string;
}

/**
 * Builds the custom ID of a component of the setup, `guildSetup.<sessionId>.<verb>:<extra>`.
 */
export function encodeGuildSetupId(action: GuildSetupAction): string {
	return encodeCustomId(GuildSetupHandlerName, action.sessionId, action.extra === '' ? action.verb : `${action.verb}:${action.extra}`);
}

const Verbs = new Set<string>(GuildSetupVerbs);

/**
 * Reads what {@linkcode encodeGuildSetupId} wrote from the content the framework parsed out of a custom ID.
 *
 * @returns The action, or `null` when the custom ID is not one of the setup.
 */
export function decodeGuildSetupId(content: unknown): GuildSetupAction | null {
	const decoded = decodeCustomIdContent(content);
	if (decoded === null) return null;

	const separator = decoded.action.indexOf(':');
	const verb = separator === -1 ? decoded.action : decoded.action.slice(0, separator);
	if (!Verbs.has(verb)) return null;

	return { sessionId: decoded.sessionId, verb: verb as GuildSetupVerb, extra: separator === -1 ? '' : decoded.action.slice(separator + 1) };
}
