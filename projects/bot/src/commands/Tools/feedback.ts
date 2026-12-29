import { renderUserFeedbackModal } from '#lib/feedback/feedback';
import { createTranslator } from '#lib/structures/commands/utils';
import { Command, RegisterCommand } from '@wolfstar/http-framework';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';

/**
 * `/feedback`, which opens a form to write to the developers of the bot: a message and up to three images that go to
 * Sentry as user feedback, as the feedback form of the website does.
 */
@RegisterCommand((builder) => applyLocalizedBuilder(builder, 'commands/feedback:name', 'commands/feedback:description'))
export class UserCommand extends Command {
	public override chatInputRun(interaction: Command.ChatInputInteraction) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		return interaction.showModal(renderUserFeedbackModal(t, interaction.user.id));
	}
}
