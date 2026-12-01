import { classifyDirectMessageError } from '#lib/moderation/common/directMessage';
import { DiscordAPIError } from '@discordjs/rest';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';

const discordError = (code: number, status = 400) => new DiscordAPIError({ code, message: 'Refused' }, code, status, 'POST', '', {});

describe('classifyDirectMessageError', () => {
	test('GIVEN the user closed their direct messages THEN it is closed', () => {
		expect(classifyDirectMessageError(discordError(RESTJSONErrorCodes.CannotSendMessagesToThisUser, 403))).toBe('closed');
	});

	test('GIVEN the user shares no server with the bot THEN it is noMutualGuilds', () => {
		expect(classifyDirectMessageError(discordError(RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds, 403))).toBe(
			'noMutualGuilds'
		);
	});

	test.each([
		['another Discord error', discordError(RESTJSONErrorCodes.UnknownUser, 404)],
		["an error that is not Discord's", new Error('socket hang up')],
		['something that is not an error', 'refused']
	])('GIVEN %s THEN it is failed', (_name, error) => {
		expect(classifyDirectMessageError(error)).toBe('failed');
	});
});
