import { FeedbackImagesInputId, FeedbackMessageInputId } from '#lib/feedback/feedback';
import { UserCommand } from '#root/commands/Tools/feedback';
import { ComponentType, TextInputStyle } from 'discord-api-types/v10';

vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getSupportedUserLanguageT: vi.fn(() => (key: string) => key)
}));

describe('/feedback', () => {
	test('GIVEN the command THEN it opens a form with a required message and up to three optional images', async () => {
		const showModal = vi.fn();
		await UserCommand.prototype.chatInputRun.call({} as never, { user: { id: '266624760782258186' }, showModal } as never);

		const [modal] = showModal.mock.calls[0]!;
		expect(modal.custom_id).toBe('feedback.266624760782258186.submit');
		const [message, images] = modal.components;
		expect(message.component).toMatchObject({
			type: ComponentType.TextInput,
			custom_id: FeedbackMessageInputId,
			style: TextInputStyle.Paragraph,
			required: true,
			max_length: 4000
		});
		expect(images).toMatchObject({ type: ComponentType.Label });
		expect(images.component).toEqual({
			type: ComponentType.FileUpload,
			custom_id: FeedbackImagesInputId,
			required: false,
			min_values: 0,
			max_values: 3
		});
	});
});
