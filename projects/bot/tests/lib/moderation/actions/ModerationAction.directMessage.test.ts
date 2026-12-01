import { ModerationActionBan } from '#lib/moderation/actions/ModerationActionBan';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';

const guild = { id: '254360814063058944' };
const refused = (code: number) => new DiscordAPIError({ code, message: 'Refused' }, code, 403, 'POST', '', {});

describe('telling the user about the case', () => {
	const error = vi.fn();
	const debug = vi.fn();
	const send = (
		fetchUser: () => Promise<unknown>,
		data: { sendDirectMessage?: boolean; directMessageFailure?: string } = { sendDirectMessage: true }
	) => {
		const run = (ModerationActionBan.prototype as unknown as { sendDirectMessage: (...args: unknown[]) => Promise<void> }).sendDirectMessage;
		return run
			.call({ isDirectMessageAvailable: true, logPrefix: '[Ban]' }, guild, { userId: '266624760782258186', fetchUser }, data)
			.then(() => data);
	};

	beforeEach(() => {
		vi.clearAllMocks();
		Object.assign(container, { logger: { error, debug } });
	});

	test.each([
		['the user has closed their direct messages', RESTJSONErrorCodes.CannotSendMessagesToThisUser, 'closed'],
		['the user has no server in common with the bot', RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds, 'noMutualGuilds']
	])('GIVEN %s THEN the case goes on and says why, without an error in the log', async (_name, code, failure) => {
		const data = await send(() => Promise.reject(refused(code)));

		expect(data.directMessageFailure).toBe(failure);
		expect(error).not.toHaveBeenCalled();
	});

	test('GIVEN any other failure THEN the case goes on too, and the error is logged', async () => {
		const data = await send(() => Promise.reject(new Error('socket hang up')));

		expect(data.directMessageFailure).toBe('failed');
		expect(error).toHaveBeenCalledOnce();
	});

	test('GIVEN no direct message was asked for THEN nothing is tried', async () => {
		const fetchUser = vi.fn();
		const data = await send(fetchUser, {});

		expect(fetchUser).not.toHaveBeenCalled();
		expect(data.directMessageFailure).toBeUndefined();
	});
});
