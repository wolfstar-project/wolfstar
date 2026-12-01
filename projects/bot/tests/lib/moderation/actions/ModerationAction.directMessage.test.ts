import type { ModerationAction } from '#lib/moderation/actions/base/ModerationAction';
import { ModerationActionBan } from '#lib/moderation/actions/ModerationActionBan';
import * as functions from '#utils/functions';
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

describe('applying and undoing an action for a user the bot cannot write to', () => {
	const created = { id: 41 };
	const insert = vi.fn(async () => created);
	const entry = {
		userId: '266624760782258186',
		duration: null,
		isUndo: () => false,
		fetchUser: () => Promise.reject(refused(RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds))
	};
	const moderation = { create: vi.fn(() => entry), insert };
	const options = { user: { id: entry.userId }, moderator: { id: '266624760782258187' }, reason: null };
	let action: ModerationActionBan;

	beforeEach(() => {
		vi.clearAllMocks();
		Object.assign(container, { logger: { error: vi.fn(), debug: vi.fn() } });
		vi.spyOn(functions, 'getModeration').mockResolvedValue(moderation as never);
		action = new ModerationActionBan();
		// What a ban and an unban do on Discord is not what is tested:
		const hooks = action as unknown as Record<string, () => Promise<unknown>>;
		for (const name of ['handleApplyPre', 'handleApplyPost', 'handleUndoPre', 'handleUndoPost']) {
			vi.spyOn(hooks, name).mockResolvedValue(undefined);
		}
		vi.spyOn(hooks, 'resolveOptions').mockResolvedValue({});
		vi.spyOn(hooks, 'resolveAppealOptions').mockResolvedValue({});
	});

	test('GIVEN no mutual guilds WHEN an action is applied THEN the case is still saved and the failure is told', async () => {
		const data: ModerationAction.Data<number> = { sendDirectMessage: true };

		await expect(action.apply(guild as never, options as never, data)).resolves.toBe(created);
		expect(insert).toHaveBeenCalledWith(entry);
		expect(data.directMessageFailure).toBe('noMutualGuilds');
	});

	test('GIVEN no mutual guilds WHEN an action is undone THEN the case is still saved and the failure is told', async () => {
		const data: ModerationAction.Data<number> = { sendDirectMessage: true };

		await expect(action.undo(guild as never, options as never, data)).resolves.toBe(created);
		expect(insert).toHaveBeenCalledWith(entry);
		expect(data.directMessageFailure).toBe('noMutualGuilds');
	});
});
