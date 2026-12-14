import type { Translator } from '#lib/structures/commands/utils';
import { downloadCaseProof } from '#lib/moderation/caseProof';
import { decodeCustomIdContent, encodeCustomId } from '@wolfstar/http-framework-utilities';
import { isSentryInitialized, Sentry } from '@wolfstar/shared-http-pieces';
import { ComponentType, TextInputStyle } from 'discord-api-types/v10';
import type { APIAttachment, APIModalInteractionResponseCallbackData, Snowflake } from 'discord-api-types/v10';

const Root = 'commands/feedback';

/** The name of the interaction handler of the feedback form, which is also the first part of its custom ID. */
const FeedbackHandlerName = 'feedback';

export const FeedbackMessageInputId = 'message';
export const FeedbackImagesInputId = 'images';

/** The most a user can write, as the feedback form of the website allows. */
export const FeedbackMessageMaximum = 4000;

/** The most images a user can attach, as the feedback form of the website allows. */
export const FeedbackImagesMaximum = 3;

/** How long Sentry has to answer before the feedback counts as not confirmed. */
const FeedbackDeliveryTimeout = 10_000;

/**
 * Builds the custom ID of the feedback form, `feedback.<userId>.submit`.
 */
export function encodeFeedbackId(userId: Snowflake): string {
	return encodeCustomId(FeedbackHandlerName, userId, 'submit');
}

/**
 * Reads what {@linkcode encodeFeedbackId} wrote from the content the framework parsed out of a custom ID.
 *
 * @returns The user the form was opened for, or `null` when the custom ID is not the one of the form.
 */
export function decodeFeedbackId(content: unknown): Snowflake | null {
	const decoded = decodeCustomIdContent(content);
	if (decoded === null || decoded.action !== 'submit') {
		return null;
	}
	return decoded.sessionId;
}

/**
 * The form `/feedback` opens: a message to write, and up to three images to attach if they want.
 */
export function renderUserFeedbackModal(t: Translator, userId: Snowflake): APIModalInteractionResponseCallbackData {
	return {
		custom_id: encodeFeedbackId(userId),
		title: t(`${Root}:modalTitle`),
		components: [
			{
				type: ComponentType.Label,
				label: t(`${Root}:messageLabel`),
				component: {
					type: ComponentType.TextInput,
					custom_id: FeedbackMessageInputId,
					style: TextInputStyle.Paragraph,
					required: true,
					min_length: 1,
					max_length: FeedbackMessageMaximum,
					placeholder: t(`${Root}:messagePlaceholder`)
				}
			},
			{
				type: ComponentType.Label,
				label: t(`${Root}:imagesLabel`),
				description: t(`${Root}:imagesDescription`, { count: FeedbackImagesMaximum }),
				component: {
					type: ComponentType.FileUpload,
					custom_id: FeedbackImagesInputId,
					required: false,
					min_values: 0,
					max_values: FeedbackImagesMaximum
				}
			}
		]
	};
}

export interface FeedbackContext {
	readonly message: string;
	readonly user: { readonly id: Snowflake; readonly username: string };
	readonly guildId: Snowflake | null;
	readonly channelId: Snowflake | null;
}

export interface FeedbackImage {
	readonly filename: string;
	readonly data: Uint8Array;
	readonly contentType: string;
}

export type FeedbackImagesResult = { readonly ok: true; readonly images: Array<FeedbackImage> } | { readonly ok: false };

/**
 * Downloads the images a user attached to the form.
 *
 * @remarks Discord only offers images in the form, but the file is checked again: only an image Discord serves, of
 * 10 MB at most, is taken. One file that cannot be read fails the whole feedback, so nothing arrives half.
 */
export async function downloadFeedbackImages(attachments: ReadonlyArray<APIAttachment>): Promise<FeedbackImagesResult> {
	const taken = attachments.slice(0, FeedbackImagesMaximum);
	const downloads = await Promise.all(taken.map((attachment) => downloadCaseProof(attachment)));

	const images: Array<FeedbackImage> = [];
	for (const [index, attachment] of taken.entries()) {
		const download = downloads[index];
		const contentType = attachment.content_type;
		if (download?.ok !== true || !contentType?.startsWith('image/')) {
			return { ok: false };
		}
		images.push({ filename: attachment.filename, data: download.data, contentType });
	}
	return { ok: true, images };
}

/**
 * - `delivered`: Sentry answered with a success.
 * - `rejected`: Sentry answered with an error.
 * - `unconfirmed`: Sentry did not answer in time.
 * - `unavailable`: the bot has no Sentry to send to.
 */
export type FeedbackDelivery = 'delivered' | 'rejected' | 'unconfirmed' | 'unavailable';

/**
 * Sends the feedback to Sentry and waits for the answer of the ingest: `captureFeedback` returns an ID and not a
 * result, so the `afterSendEvent` hook of the client says how it went.
 */
export function sendFeedback(feedback: FeedbackContext, images: ReadonlyArray<FeedbackImage>): Promise<FeedbackDelivery> {
	const client = Sentry.getClient();
	if (!isSentryInitialized() || client === undefined) {
		return Promise.resolve('unavailable');
	}

	return new Promise<FeedbackDelivery>((resolve) => {
		let eventId: string | undefined;
		let stop = () => {};
		const finish = (delivery: FeedbackDelivery) => {
			clearTimeout(timer);
			stop();
			resolve(delivery);
		};
		const timer = setTimeout(() => finish('unconfirmed'), FeedbackDeliveryTimeout);

		stop = client.on('afterSendEvent', (event, response) => {
			if (event.event_id !== eventId) {
				return;
			}
			const status = response?.statusCode;
			finish(status !== undefined && status >= 200 && status < 300 ? 'delivered' : 'rejected');
		});

		const tags = { user_id: feedback.user.id, guild: feedback.guildId ?? undefined, channel: feedback.channelId ?? undefined };

		try {
			eventId = Sentry.captureFeedback(
				{ message: feedback.message, name: feedback.user.username, source: 'discord-command', tags },
				{
					captureContext: { user: { id: feedback.user.id, username: feedback.user.username } },
					attachments: images.map((image) => ({ filename: image.filename, data: image.data, contentType: image.contentType }))
				}
			);
		} catch {
			// The SDK refused to build the event, so nothing was sent:
			finish('rejected');
		}
	});
}
