import { FeedbackImagesInputId, FeedbackMessageInputId, sendFeedback, downloadFeedbackImages } from '#lib/feedback/feedback';
import { UserInteractionHandler } from '#root/interaction-handlers/feedback';
import { statusContaining } from '../mocks/status';

vi.mock('@wolfstar/plugin-i18next', async (original) => ({
	...(await original<object>()),
	getSupportedUserLanguageT: () => (key: string) => key
}));
vi.mock('#lib/feedback/feedback', async (original) => ({
	...(await original<object>()),
	downloadFeedbackImages: vi.fn(),
	sendFeedback: vi.fn()
}));

const userId = '266624760782258186';
const image = { id: '1', filename: 'a.png', url: 'https://cdn.discordapp.com/a.png', size: 10, content_type: 'image/png' };

const handler = () =>
	new UserInteractionHandler(
		{ name: 'feedback', path: '/interaction-handlers/feedback.ts', root: '/', store: { name: 'interaction-handlers' } } as never,
		{}
	);

function submit(message: string, attachmentIds: Array<string> = []) {
	const answers: Array<unknown> = [];
	const interaction = {
		user: { id: userId, username: 'wolf' },
		guildId: '254360814063058944',
		channelId: '1',
		data: {
			components: [
				{ type: 18, component: { custom_id: FeedbackMessageInputId, value: message } },
				{ type: 18, component: { custom_id: FeedbackImagesInputId, values: attachmentIds } }
			],
			resolved: { attachments: { '1': image } }
		},
		reply: async (data: unknown) => void answers.push(['reply', data]),
		defer: async () => ({ update: async (data: unknown) => void answers.push(['update', data]) })
	};
	return { interaction: interaction as never, answers };
}

describe('the form of /feedback', () => {
	beforeEach(() => {
		vi.mocked(downloadFeedbackImages).mockReset().mockResolvedValue({ ok: true, images: [] });
		vi.mocked(sendFeedback).mockReset().mockResolvedValue('delivered');
	});

	test('GIVEN a message and an image THEN both go to Sentry with who sent them and where, and they are thanked', async () => {
		vi.mocked(downloadFeedbackImages).mockResolvedValue({
			ok: true,
			images: [{ filename: 'a.png', data: new Uint8Array([1]), contentType: 'image/png' }]
		});
		const { interaction, answers } = submit('  It broke  ', ['1']);
		await handler().run(interaction, [userId, 'submit']);

		expect(downloadFeedbackImages).toHaveBeenCalledWith([image]);
		expect(sendFeedback).toHaveBeenCalledWith(
			{ message: 'It broke', user: { id: userId, username: 'wolf' }, guildId: '254360814063058944', channelId: '1' },
			[expect.objectContaining({ filename: 'a.png' })]
		);
		expect(answers).toEqual([['update', statusContaining('commands/feedback:sent')]]);
	});

	test.each([
		['rejected', 'commands/feedback:failed'],
		['unconfirmed', 'commands/feedback:failed'],
		['unavailable', 'commands/feedback:unavailable']
	] as const)('GIVEN Sentry that answers %s THEN they are not told it was sent', async (delivery, key) => {
		vi.mocked(sendFeedback).mockResolvedValue(delivery);
		const { interaction, answers } = submit('It broke');
		await handler().run(interaction, [userId, 'submit']);

		expect(answers).toEqual([['update', statusContaining(key)]]);
	});

	test('GIVEN an image that cannot be read THEN nothing is sent', async () => {
		vi.mocked(downloadFeedbackImages).mockResolvedValue({ ok: false });
		const { interaction, answers } = submit('It broke', ['1']);
		await handler().run(interaction, [userId, 'submit']);

		expect(sendFeedback).not.toHaveBeenCalled();
		expect(answers).toEqual([['update', statusContaining('commands/feedback:imagesFailed')]]);
	});

	test('GIVEN a message of spaces THEN nothing is sent', async () => {
		const { interaction, answers } = submit('   ');
		await handler().run(interaction, [userId, 'submit']);

		expect(sendFeedback).not.toHaveBeenCalled();
		expect(answers).toEqual([['reply', statusContaining('commands/feedback:empty')]]);
	});

	test('GIVEN a custom ID that is not the form THEN it says it expired', async () => {
		const { interaction, answers } = submit('It broke');
		await handler().run(interaction, ['x']);

		expect(sendFeedback).not.toHaveBeenCalled();
		expect(answers).toEqual([['reply', statusContaining('expired')]]);
	});
});
