import { decodeFeedbackId, downloadFeedbackImages, FeedbackImagesInputId, FeedbackMessageInputId, sendFeedback } from '#lib/feedback/feedback';
import { createTranslator } from '#lib/structures/commands/utils';
import { renderStatus } from '#utils/status';
import { InteractionHandler } from '@wolfstar/http-framework';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { MessageFlags } from 'discord-api-types/v10';
import { getModalValue, getModalValues } from 'wolfstar-shared';

const Root = 'commands/feedback';

/**
 * Handles the form `/feedback` opens: the images are downloaded and the message and the images go to Sentry, and the
 * user is told they were sent only when Sentry accepted them.
 */
export class UserInteractionHandler extends InteractionHandler {
	public override async run(interaction: InteractionHandler.Interaction, content: unknown) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		if (decodeFeedbackId(content) === null) {
			return interaction.reply(renderStatus('error', getDefaultExpiredReply()));
		}

		// Only the form carries this custom ID, which is a modal that is submitted:
		const modal = interaction as InteractionHandler.ModalInteraction;
		const message = getModalValue(modal.data.components, FeedbackMessageInputId)?.trim() ?? '';
		if (message === '') {
			return modal.reply(renderStatus('error', t(`${Root}:empty`)));
		}

		// Downloading the images and waiting for Sentry may take longer than Discord waits for an answer:
		const deferred = await modal.defer({ flags: MessageFlags.Ephemeral });

		const resolved = modal.data.resolved?.attachments ?? {};
		const attachments = getModalValues(modal.data.components, FeedbackImagesInputId).flatMap((id) => resolved[id] ?? []);
		const downloaded = await downloadFeedbackImages(attachments);
		if (!downloaded.ok) {
			return deferred.update(renderStatus('error', t(`${Root}:imagesFailed`)));
		}

		const delivery = await sendFeedback(
			{ message, user: modal.user, guildId: modal.guildId ?? null, channelId: modal.channelId ?? null },
			downloaded.images
		);
		if (delivery === 'delivered') {
			this.container.logger.debug(`[Feedback] Sent the feedback of ${modal.user.id} to Sentry`);
			return deferred.update(renderStatus('success', t(`${Root}:sent`)));
		}

		this.container.logger.warn(`[Feedback] The feedback of ${modal.user.id} did not reach Sentry: ${delivery}`);
		return deferred.update(renderStatus('error', t(delivery === 'unavailable' ? `${Root}:unavailable` : `${Root}:failed`)));
	}
}
