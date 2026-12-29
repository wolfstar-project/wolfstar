import { FeedbackDetailsInputId, FeedbackReasonInputId } from '#lib/guild-setup/goodbye';
import { UserInteractionHandler } from '#root/interaction-handlers/guildFeedback';
import { ModalSubmitInteraction } from '@wolfstar/http-framework';
import { isSentryInitialized, Sentry } from '@wolfstar/shared-http-pieces';
import { ComponentType } from 'discord-api-types/v10';
import { statusContaining } from '../mocks/status';

vi.mock('@wolfstar/http-framework', async (original) => ({
	...(await original<typeof import('@wolfstar/http-framework')>()),
	ModalSubmitInteraction: function ModalSubmitInteraction() {}
}));
vi.mock('@wolfstar/plugin-i18next', async (original) => ({
	...(await original<typeof import('@wolfstar/plugin-i18next')>()),
	getSupportedUserLanguageT: () => (key: string) => key
}));
vi.mock('@wolfstar/shared-http-pieces', async (original) => {
	const actual = await original<typeof import('@wolfstar/shared-http-pieces')>();
	return { ...actual, isSentryInitialized: vi.fn(() => true), Sentry: { ...actual.Sentry, captureFeedback: vi.fn(() => 'event') } };
});

const guildId = '254360814063058944';
const userId = '266624760782258186';

const handler = () =>
	new UserInteractionHandler(
		{ name: 'guildFeedback', path: '/interaction-handlers/guildFeedback.ts', root: '/', store: { name: 'interaction-handlers' } } as never,
		{}
	);

function click() {
	const modals: { custom_id: string; components: unknown[] }[] = [];
	const interaction = {
		user: { id: userId, username: 'wolf' },
		showModal: async (modal: { custom_id: string; components: unknown[] }) => void modals.push(modal),
		reply: async () => undefined
	};
	return { interaction: interaction as never, modals };
}

function submit(values: Record<string, string>) {
	const answers: unknown[] = [];
	const interaction = Object.assign(Object.create(ModalSubmitInteraction.prototype), {
		user: { id: userId, username: 'wolf' },
		data: { components: Object.entries(values).map(([custom_id, value]) => ({ custom_id, value })) },
		reply: async (data: unknown) => void answers.push(['reply', data]),
		update: async (data: unknown) => void answers.push(['update', data])
	});
	return { interaction: interaction as never, answers };
}

describe('the feedback of a server that removed the bot', () => {
	beforeEach(() => {
		vi.mocked(Sentry.captureFeedback).mockClear();
		vi.mocked(isSentryInitialized).mockReturnValue(true);
	});

	test('GIVEN the button of the goodbye THEN it opens a form with the reasons and a box for details', async () => {
		const { interaction, modals } = click();
		await handler().run(interaction, [guildId, 'open']);

		expect(modals).toHaveLength(1);
		expect(modals[0]!.custom_id).toBe(`guildFeedback.${guildId}.submit`);
		const text = JSON.stringify(modals[0]!.components);
		expect(text).toContain(`"type":${ComponentType.RadioGroup}`);
		expect(text).toContain(FeedbackReasonInputId);
		expect(text).toContain(FeedbackDetailsInputId);
	});

	test('GIVEN a submitted form THEN Sentry gets the feedback with the server and the reason, and the message thanks them', async () => {
		const { interaction, answers } = submit({ [FeedbackReasonInputId]: 'broken', [FeedbackDetailsInputId]: 'The logs stopped.' });
		await handler().run(interaction, [guildId, 'submit']);

		expect(Sentry.captureFeedback).toHaveBeenCalledWith(
			expect.objectContaining({
				message: expect.stringContaining('The logs stopped.'),
				name: 'wolf',
				source: 'bot-removed',
				tags: expect.objectContaining({ guild: guildId, reason: 'broken' })
			}),
			{ captureContext: { user: { id: userId, username: 'wolf' } } }
		);
		expect(answers).toEqual([['update', statusContaining('commands/setup:feedbackSent')]]);
	});

	test('GIVEN a reason with no details THEN the feedback still has a message', async () => {
		const { interaction } = submit({ [FeedbackReasonInputId]: 'testing' });
		await handler().run(interaction, [guildId, 'submit']);

		expect(Sentry.captureFeedback).toHaveBeenCalledWith(
			expect.objectContaining({ message: expect.stringContaining('testing') }),
			expect.anything()
		);
	});

	test('GIVEN a reason that is not one of the form THEN nothing is sent', async () => {
		const { interaction, answers } = submit({ [FeedbackReasonInputId]: 'made-up' });
		await handler().run(interaction, [guildId, 'submit']);

		expect(Sentry.captureFeedback).not.toHaveBeenCalled();
		expect(answers).toEqual([['reply', statusContaining('expired')]]);
	});

	test('GIVEN no Sentry THEN nothing is sent and they are told it could not be', async () => {
		vi.mocked(isSentryInitialized).mockReturnValue(false);
		const { interaction, answers } = submit({ [FeedbackReasonInputId]: 'broken' });
		await handler().run(interaction, [guildId, 'submit']);

		expect(Sentry.captureFeedback).not.toHaveBeenCalled();
		expect(answers).toEqual([['reply', statusContaining('commands/setup:feedbackUnavailable')]]);
	});
});
