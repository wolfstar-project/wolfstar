import { DiscordAPIError } from '@discordjs/rest';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';

/**
 * Why the direct message of a case could not be delivered:
 *
 * - `closed`: the user takes no direct messages from the bot, they closed them or blocked it.
 * - `noMutualGuilds`: the user shares no server with the bot, which is what a ban or a kick leaves them with.
 * - `failed`: anything else, which is logged.
 */
export type DirectMessageFailure = 'closed' | 'noMutualGuilds' | 'failed';

/**
 * Tells why a direct message was refused, or whether it was not the user who refused it.
 *
 * @param error - What the send threw.
 * @returns The refusal of the user, or `failed` for any other error.
 */
export function classifyDirectMessageError(error: unknown): DirectMessageFailure {
	if (error instanceof DiscordAPIError) {
		if (error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser) return 'closed';
		if (error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds) return 'noMutualGuilds';
	}

	return 'failed';
}
