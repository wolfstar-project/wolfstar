import { UserTask } from '#root/scheduled-tasks/postCommands';
import { container } from '@wolfstar/http-framework';

describe('postCommands', () => {
	const commands = [{ name: 'ban', description: 'Bans a user' }];
	const fetchMock = vi.fn();

	beforeEach(() => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('CLIENT_ID', '254360814063058944');
		vi.stubEnv('DISCORD_BOT_LIST_TOKEN', 'secret');
		vi.stubGlobal('fetch', fetchMock.mockResolvedValue({ ok: true, status: 200 }));
		vi.spyOn(container.applicationCommandRegistry, 'toJSON').mockReturnValue(commands as never);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		fetchMock.mockReset();
	});

	const run = () => UserTask.prototype.run.call({});

	test('GIVEN production with a token THEN posts the commands', async () => {
		await run();

		expect(fetchMock).toHaveBeenCalledWith('https://discordbotlist.com/api/v1/bots/254360814063058944/commands', {
			body: JSON.stringify(commands),
			headers: { 'content-type': 'application/json', authorization: 'Bot secret' },
			method: 'POST'
		});
	});

	test('GIVEN no token THEN posts nothing', async () => {
		vi.stubEnv('DISCORD_BOT_LIST_TOKEN', '');
		await run();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test('GIVEN another environment THEN posts nothing', async () => {
		vi.stubEnv('NODE_ENV', 'development');
		await run();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test('GIVEN a network failure THEN does not throw', async () => {
		fetchMock.mockRejectedValue(new Error('down'));
		await expect(run()).resolves.toBeNull();
	});
});
