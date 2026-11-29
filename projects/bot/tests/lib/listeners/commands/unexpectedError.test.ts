import { handleCommandError } from '#root/listeners/commands/_chat-input-shared';
import { container } from '@wolfstar/http-framework';
import { MessageFlags } from 'discord-api-types/v10';

const { interaction } = vi.hoisted(() => ({ interaction: { replied: false, user: { id: 'owner' }, reply: vi.fn(), followup: vi.fn() } }));
vi.mock('#root/config', () => ({ OWNERS: ['owner'] }));
vi.mock('@wolfstar/http-framework', async (original) => ({
	...(await original<typeof import('@wolfstar/http-framework')>()),
	makeInteraction: () => interaction
}));
vi.mock('@wolfstar/plugin-i18next', async (original) => ({
	...(await original<typeof import('@wolfstar/plugin-i18next')>()),
	getSupportedUserLanguageT: () => (key: string, options?: unknown) => `${key} ${JSON.stringify(options)}`
}));
vi.mock('@wolfstar/shared-http-pieces', () => ({ isSentryInitialized: () => false }));

const context = { command: { name: 'whois' }, interaction: { data: { name: 'whois', type: 1, options: [{ type: 1, name: 'user' }] } } };
beforeEach(() => {
	vi.clearAllMocks();
	interaction.replied = false;
	Object.assign(container, { logger: { warn: vi.fn() } });
});

test('a fresh interaction is answered before yielding and owner details are ephemeral', async () => {
	const pending = handleCommandError(new Error('diagnostic-marker'), context as never, null);
	expect(interaction.reply).toHaveBeenCalledOnce();
	expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain('diagnostic-marker');
	expect(interaction.reply.mock.calls[0][0].flags & MessageFlags.Ephemeral).toBeTruthy();
	await pending;
});

test('an acknowledged interaction completes safely before sending private owner details', async () => {
	interaction.replied = true;
	await handleCommandError(new Error('diagnostic-marker'), context as never, null);
	expect(interaction.followup).toHaveBeenCalledTimes(2);
	expect(JSON.stringify(interaction.followup.mock.calls[0])).not.toContain('diagnostic-marker');
	expect(JSON.stringify(interaction.followup.mock.calls[1])).toContain('diagnostic-marker');
	expect(interaction.followup.mock.calls[1][0].flags & MessageFlags.Ephemeral).toBeTruthy();
});

test('a failed first follow-up never sends private detail as a replacement first response', async () => {
	interaction.replied = true;
	interaction.followup.mockRejectedValueOnce(new Error('unavailable'));
	await handleCommandError(new Error('diagnostic-marker'), context as never, null);
	expect(interaction.followup).toHaveBeenCalledOnce();
	expect(JSON.stringify(interaction.followup.mock.calls[0])).not.toContain('diagnostic-marker');
});

describe('a user who is not a bot owner', () => {
	beforeEach(() => {
		interaction.user.id = 'user';
	});

	afterEach(() => {
		interaction.user.id = 'owner';
	});

	test('GIVEN a fresh interaction THEN the answer has no technical details', async () => {
		await handleCommandError(new Error('diagnostic-marker'), context as never, null);
		expect(interaction.reply).toHaveBeenCalledOnce();
		expect(JSON.stringify(interaction.reply.mock.calls[0])).not.toContain('diagnostic-marker');
	});

	test('GIVEN an acknowledged interaction THEN one follow-up is sent and it has no technical details', async () => {
		interaction.replied = true;
		await handleCommandError(new Error('diagnostic-marker'), context as never, null);
		expect(interaction.followup).toHaveBeenCalledOnce();
		expect(JSON.stringify(interaction.followup.mock.calls[0])).not.toContain('diagnostic-marker');
	});
});

test('GIVEN a command that does not only read THEN its recovery text tells to check whether it took effect', async () => {
	const other = { command: { name: 'ban' }, interaction: { data: { name: 'ban', type: 1, options: [{ type: 1, name: 'add' }] } } };
	await handleCommandError(new Error('diagnostic-marker'), other as never, null);
	expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain('events/errors:unexpectedRetry ');
	expect(JSON.stringify(interaction.reply.mock.calls[0])).not.toContain('unexpectedRetryReadOnly');
});

test('GIVEN a command that only reads THEN its recovery text tells to try again', async () => {
	await handleCommandError(new Error('diagnostic-marker'), context as never, null);
	expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain('unexpectedRetryReadOnly');
});
