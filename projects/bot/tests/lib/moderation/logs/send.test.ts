import { sendLogMessage } from '#lib/moderation/logs/send';
import { readSettings } from '#lib/database/settings/functions';
import { sendThroughLogWebhook } from '#lib/moderation/logs/webhooks';
import { ExperimentKeys } from '#utils/experiments';
import { container } from '@wolfstar/http-framework';
import { DiscordAPIError } from '@discordjs/rest';
import { ChannelType, ComponentType, MessageFlags } from 'discord-api-types/v10';

vi.mock('#lib/database/settings/functions', () => ({ readSettings: vi.fn() }));
vi.mock('#lib/moderation/logs/webhooks', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/moderation/logs/webhooks')>()),
	sendThroughLogWebhook: vi.fn()
}));

const guildId = '254360814063058944';
const channelId = '254360814063058945';
const message = { embeds: [{ description: 'A log' }] };

function createChannel(type: ChannelType = ChannelType.GuildText) {
	return { id: channelId, guildId, type, send: vi.fn(async () => ({ id: '1' })) };
}

function mockSettings(logsWebhooks: boolean, modulesLogs = true) {
	vi.mocked(readSettings).mockResolvedValue({ logsWebhooks, modulesLogs } as never);
}

describe('sendLogMessage', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mockSettings(true);
		vi.mocked(sendThroughLogWebhook).mockResolvedValue(true);
	});

	test('GIVEN the webhooks turned on THEN the log goes through the webhook, and the bot sends nothing', async () => {
		const channel = createChannel();

		await sendLogMessage(channel as never, 'logsMemberAdd', message);

		expect(sendThroughLogWebhook).toHaveBeenCalledWith(guildId, channelId, message, undefined);
		expect(channel.send).not.toHaveBeenCalled();
	});

	test('GIVEN the webhooks turned off, as they are by default THEN the log is a regular message', async () => {
		mockSettings(false);
		const channel = createChannel();

		await sendLogMessage(channel as never, 'logsMemberAdd', message);

		expect(sendThroughLogWebhook).not.toHaveBeenCalled();
		expect(channel.send).toHaveBeenCalledWith(message);
	});

	test('GIVEN a webhook that could not send THEN the log is sent as a regular message, so it is not lost', async () => {
		vi.mocked(sendThroughLogWebhook).mockResolvedValue(false);
		const channel = createChannel();

		await sendLogMessage(channel as never, 'logsMemberAdd', message);

		expect(channel.send).toHaveBeenCalledWith(message);
	});

	test.each(['moderationChannel', 'reportsChannel'])('GIVEN %s THEN it stays a regular message of the bot', async (key) => {
		const channel = createChannel();

		await sendLogMessage(channel as never, key, message);

		expect(sendThroughLogWebhook).not.toHaveBeenCalled();
		expect(channel.send).toHaveBeenCalledWith(message);
	});

	test('GIVEN a forward, which a webhook cannot send THEN it is a regular message', async () => {
		const channel = createChannel();
		const forward = { forward: { message: '1', channel: '2' } };

		await sendLogMessage(channel as never, 'logsImage', forward);

		expect(sendThroughLogWebhook).not.toHaveBeenCalled();
		expect(channel.send).toHaveBeenCalledWith(forward);
	});

	test('GIVEN a thread THEN the log goes through the webhook of its parent, posted in the thread', async () => {
		const channel = { ...createChannel(ChannelType.PublicThread), parentId: '254360814063058999' };

		await sendLogMessage(channel as never, 'logsMemberAdd', message);

		expect(sendThroughLogWebhook).toHaveBeenCalledWith(guildId, '254360814063058999', message, channelId);
		expect(channel.send).not.toHaveBeenCalled();
	});

	test('GIVEN a thread whose webhook cannot send THEN the log is sent to the thread by the bot', async () => {
		vi.mocked(sendThroughLogWebhook).mockResolvedValue(false);
		const channel = { ...createChannel(ChannelType.PublicThread), parentId: '254360814063058999' };

		await sendLogMessage(channel as never, 'logsMemberAdd', message);

		expect(channel.send).toHaveBeenCalledWith(message);
	});

	test('GIVEN a channel that is not text THEN it is a regular message', async () => {
		const channel = createChannel(ChannelType.GuildForum);

		await sendLogMessage(channel as never, 'logsMemberAdd', message);

		expect(sendThroughLogWebhook).not.toHaveBeenCalled();
		expect(channel.send).toHaveBeenCalledWith(message);
	});

	test('GIVEN the Events module turned off THEN a log of the events of the server is not sent', async () => {
		mockSettings(true, false);
		const channel = createChannel();

		await sendLogMessage(channel as never, 'logsMemberAdd', message);

		expect(sendThroughLogWebhook).not.toHaveBeenCalled();
		expect(channel.send).not.toHaveBeenCalled();
	});

	// The two logs below have no webhook to go through, so only the kind of their key keeps them from being sent:
	test('GIVEN the Events module turned off THEN the logsImage forward, which no webhook can send, is not sent', async () => {
		mockSettings(true, false);
		const channel = createChannel();
		const forward = { forward: { message: '1', channel: '2' } };

		await sendLogMessage(channel as never, 'logsImage', forward);

		expect(sendThroughLogWebhook).not.toHaveBeenCalled();
		expect(channel.send).not.toHaveBeenCalled();
	});

	test('GIVEN the Events module turned off THEN a log of a channel that is not text, which has no webhook, is not sent', async () => {
		mockSettings(true, false);
		const channel = createChannel(ChannelType.GuildForum);

		await sendLogMessage(channel as never, 'logsMemberAdd', message);

		expect(sendThroughLogWebhook).not.toHaveBeenCalled();
		expect(channel.send).not.toHaveBeenCalled();
	});

	test.each(['moderationChannel', 'reportsChannel', 'honeypotLogChannel'])(
		'GIVEN the Events module turned off THEN %s, of another module, is still sent',
		async (key) => {
			mockSettings(false, false);
			const channel = createChannel();

			await sendLogMessage(channel as never, key, message);

			expect(channel.send).toHaveBeenCalledWith(message);
		}
	);

	describe('components layout', () => {
		const embedLog = { embeds: [{ description: 'A log', footer: { text: 'Role Created' } }] };

		const isEligible = vi.fn<(key: string, type: string, id: string) => boolean>();

		beforeEach(() => {
			isEligible.mockReturnValue(true);
			container.experiments = { isEligible } as never;
			vi.mocked(readSettings).mockResolvedValue({
				logsWebhooks: false,
				modulesLogs: true,
				logsComponentsLayout: true,
				timeFormat: 'ShortDateTime'
			} as never);
		});

		afterEach(() => {
			container.experiments = null;
		});

		test('GIVEN the layout turned on THEN the embed of the log of an event is sent as components', async () => {
			const channel = createChannel();

			await sendLogMessage(channel as never, 'logsRoleCreate', embedLog);

			const [sent] = channel.send.mock.calls[0] as unknown as [{ embeds?: unknown; components: unknown[]; flags: number }];
			expect(sent.embeds).toBeUndefined();
			expect(sent.components).toHaveLength(1);
			expect(sent.flags).toBe(MessageFlags.IsComponentsV2);
		});

		test('GIVEN the layout turned on THEN the experiment is asked about the guild', async () => {
			await sendLogMessage(createChannel() as never, 'logsRoleCreate', embedLog);

			expect(isEligible).toHaveBeenCalledWith(ExperimentKeys.LogsComponentsLayout, 'guild', guildId);
		});

		test('GIVEN the layout turned on and the experiment off for the server THEN the log stays an embed', async () => {
			isEligible.mockReturnValue(false);
			const channel = createChannel();

			await sendLogMessage(channel as never, 'logsRoleCreate', embedLog);

			expect(channel.send).toHaveBeenCalledWith(embedLog);
		});

		test('GIVEN no Ring THEN the log stays an embed', async () => {
			container.experiments = null;
			const channel = createChannel();

			await sendLogMessage(channel as never, 'logsRoleCreate', embedLog);

			expect(channel.send).toHaveBeenCalledWith(embedLog);
		});

		test.each(['moderationChannel', 'reportsChannel', 'honeypotLogChannel'])('GIVEN the layout turned on THEN %s stays an embed', async (key) => {
			const channel = createChannel();

			await sendLogMessage(channel as never, key, embedLog);

			expect(channel.send).toHaveBeenCalledWith(embedLog);
		});
	});

	describe('review menu', () => {
		const container17 = { type: ComponentType.Container, components: [] };
		const menuRow = { type: ComponentType.ActionRow, components: [{ type: ComponentType.OverflowMenu, groups: [] }] };
		const withMenu = { flags: MessageFlags.IsComponentsV2, components: [container17, menuRow] };
		const refused = () =>
			new DiscordAPIError({ code: 50_035, message: 'Invalid Form Body' }, 50_035, 400, 'POST', 'https://discord.com', {} as never);

		beforeEach(() => mockSettings(false));

		test('GIVEN Discord refuses the menu THEN the log is sent again without it', async () => {
			const channel = createChannel();
			channel.send.mockRejectedValueOnce(refused());

			await sendLogMessage(channel as never, 'moderationChannel', withMenu as never);

			expect(channel.send).toHaveBeenCalledTimes(2);
			expect(channel.send).toHaveBeenLastCalledWith({ flags: MessageFlags.IsComponentsV2, components: [container17] });
		});

		test('GIVEN Discord refuses a log that has no menu THEN the error is thrown', async () => {
			const channel = createChannel();
			channel.send.mockRejectedValue(refused());

			await expect(sendLogMessage(channel as never, 'moderationChannel', message)).rejects.toThrow('Invalid Form Body');
			expect(channel.send).toHaveBeenCalledTimes(1);
		});

		test('GIVEN an error that is not Discord refusing the message THEN it is thrown and the log is not sent again', async () => {
			const channel = createChannel();
			channel.send.mockRejectedValue(new Error('network'));

			await expect(sendLogMessage(channel as never, 'moderationChannel', withMenu as never)).rejects.toThrow('network');
			expect(channel.send).toHaveBeenCalledTimes(1);
		});
	});
});
