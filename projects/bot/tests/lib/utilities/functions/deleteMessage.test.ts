import { deleteMessage } from '#utils/functions';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';

const channelId = '254360814063058945';
const messageId = '254360814063058946';
const markKey = `wolfstar:logs:own-delete:${channelId}:${messageId}`;

function apiError(code: RESTJSONErrorCodes) {
	return new DiscordAPIError({ code, message: 'error' }, code, 403, 'DELETE', '/channels', {});
}

describe('deleteMessage and the marks of the deletions of the bot', () => {
	const del = vi.fn(async () => 1);
	const original = container.redis;

	function createMessage(remove: () => Promise<unknown>) {
		return { id: messageId, channelId, editedTimestamp: null, delete: vi.fn(remove) } as never;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		container.redis = { status: 'ready', del } as never;
	});

	afterAll(() => {
		container.redis = original;
	});

	test('GIVEN a deletion Discord refuses THEN the mark of the message is forgotten and the error thrown', async () => {
		await expect(deleteMessage(createMessage(async () => Promise.reject(apiError(RESTJSONErrorCodes.MissingPermissions))))).rejects.toThrow(
			'error'
		);
		expect(del).toHaveBeenCalledWith(markKey);
	});

	test('GIVEN a message somebody else deleted first THEN its mark is forgotten too', async () => {
		await deleteMessage(createMessage(async () => Promise.reject(apiError(RESTJSONErrorCodes.UnknownMessage))));
		expect(del).toHaveBeenCalledWith(markKey);
	});

	test('GIVEN a deletion that works THEN the mark stays for the log', async () => {
		await deleteMessage(createMessage(async () => undefined));
		expect(del).not.toHaveBeenCalled();
	});
});
