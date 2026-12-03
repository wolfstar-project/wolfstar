import {
	decodeGuildFeedbackId,
	FeedbackDetailsInputId,
	FeedbackReasonInputId,
	formatFeedbackMessage,
	isFeedbackReason,
	renderFeedbackModal
} from '#lib/guild-setup/goodbye';
import { createTranslator } from '#lib/structures/commands/utils';
import { renderStatus, renderStatusUpdate } from '#utils/status';
import { InteractionHandler, ModalSubmitInteraction } from '@wolfstar/http-framework';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { isSentryInitialized, Sentry } from '@wolfstar/shared-http-pieces';
import { getModalValue } from 'wolfstar-shared';

type ModalInteraction = InteractionHandler.ModalInteraction;
type ComponentInteraction = Exclude<InteractionHandler.Interaction, ModalInteraction>;

const Root = 'commands/setup';

/**
 * Handles the feedback of a server that removed the bot, see `lib/guild-setup/goodbye.ts`: the button of the goodbye
 * opens a form, and what is submitted goes to Sentry as user feedback, as the feedback form of the website does.
 *
 * @remarks It runs in the direct messages of the owner, with no server: the server is the one in the custom ID.
 */
export class UserInteractionHandler extends InteractionHandler {
	public override async run(interaction: InteractionHandler.Interaction, content: unknown) {
		const action = decodeGuildFeedbackId(content);
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const fail = (message: string) => interaction.reply(renderStatus('error', message));
		if (action === null) return fail(getDefaultExpiredReply());

		if (!(interaction instanceof ModalSubmitInteraction)) {
			if (action.verb !== 'open') return fail(getDefaultExpiredReply());
			return (interaction as ComponentInteraction).showModal(renderFeedbackModal(t, action.guildId));
		}

		const modal = interaction as ModalInteraction;
		const reason = getModalValue(modal.data.components, FeedbackReasonInputId);
		if (action.verb !== 'submit' || !isFeedbackReason(reason)) return fail(getDefaultExpiredReply());

		if (!isSentryInitialized()) {
			this.container.logger.warn(`[Setup] Could not send the feedback about ${action.guildId}: Sentry is not set up`);
			return fail(t(`${Root}:feedbackUnavailable`));
		}

		const details = getModalValue(modal.data.components, FeedbackDetailsInputId)?.trim() ?? '';
		const { user } = modal;
		Sentry.captureFeedback(
			{
				message: formatFeedbackMessage(reason, details),
				name: user.username,
				source: 'bot-removed',
				tags: { guild: action.guildId, reason }
			},
			{ captureContext: { user: { id: user.id, username: user.username } } }
		);
		this.container.logger.debug(`[Setup] Sent the feedback about ${action.guildId} to Sentry`);
		return modal.update(renderStatusUpdate('success', t(`${Root}:feedbackSent`)));
	}
}
