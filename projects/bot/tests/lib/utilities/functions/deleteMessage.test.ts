import { attachOwnDeleteMark, markOwnMessageDelete } from '#lib/moderation/logs/ownDeletes';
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
	const stored = new Map<string, string>();
	const original = container.redis;

	function createMessage(remove: () => Promise<unknown>) {
		return { id: messageId, channelId, editedTimestamp: null, delete: vi.fn(remove) } as never;
	}

	beforeEach(() => {
		stored.clear();
		container.redis = {
			status: 'ready',
			set: async (name: string, value: string, ...options: unknown[]) => {
				if (options.includes('NX') && stored.has(name)) return null;
				if (options.includes('XX') && !stored.has(name)) return null;
				stored.set(name, value);
				return 'OK';
			},
			eval: async (_script: string, _keys: number, name: string, expected: string) =>
				stored.get(name) === expected ? Number(stored.delete(name)) : 0
		} as never;
	});

	afterAll(() => {
		container.redis = original;
	});

	async function markFor(message: object) {
		const value = await markOwnMessageDelete(channelId, messageId, { kind: 'automod', ruleId: 'rule' });
		if (value !== null) attachOwnDeleteMark(message, value);
	}

	test('GIVEN a deletion Discord refuses THEN the mark it wrote is forgotten and the error thrown', async () => {
		const message = createMessage(async () => Promise.reject(apiError(RESTJSONErrorCodes.MissingPermissions)));
		await markFor(message);
		await expect(deleteMessage(message)).rejects.toThrow('error');
		expect(stored.has(markKey)).toBe(false);
	});

	test('GIVEN a message its author deleted just before THEN the mark this deletion wrote is forgotten', async () => {
		const message = createMessage(async () => Promise.reject(apiError(RESTJSONErrorCodes.UnknownMessage)));
		await markFor(message);
		await deleteMessage(message);
		expect(stored.has(markKey)).toBe(false);
	});

	test('GIVEN a message another rule already deleted THEN the mark of that deletion stays', async () => {
		stored.set(markKey, 'automod:other');
		const message = createMessage(async () => Promise.reject(apiError(RESTJSONErrorCodes.UnknownMessage)));
		await markFor(message);
		await deleteMessage(message);
		expect(stored.get(markKey)).toBe('automod:other');
	});

	test('GIVEN a deletion that works THEN the mark stays for the log', async () => {
		const message = createMessage(async () => undefined);
		await markFor(message);
		await deleteMessage(message);
		expect(stored.get(markKey)).toBe('automod:rule');
	});
});
