import { resolveOnErrorCodes } from '#common';
import { createTranslator, type Translator } from '#lib/structures/commands/utils';
import { claimOnce } from '#utils/claims';
import { decodeCustomIdContent, encodeCustomId } from '@wolfstar/http-framework-utilities';
import { container } from '@wolfstar/http-framework';
import type { Guild } from '@wolfstar/plugin-gateway';
import { fetchT } from '@wolfstar/plugin-i18next';
import {
	ButtonStyle,
	ComponentType,
	MessageFlags,
	RESTJSONErrorCodes,
	TextInputStyle,
	type APIModalInteractionResponseCallbackData,
	type RESTPostAPIChannelMessageJSONBody,
	type Snowflake
} from 'discord-api-types/v10';
import { escapeMarkdown } from 'wolfstar-shared';

const Root = 'commands/setup';

/** The name of the interaction handler of the feedback, which is also the first part of its custom IDs. */
const GuildFeedbackHandlerName = 'guildFeedback';

/**
 * How long a goodbye is remembered, so a server gets one however many processes see the bot leave it.
 */
const GoodbyeClaimSeconds = 60 * 60;

/** Why a server removed the bot, the choices of the feedback form. */
export const FeedbackReasons = ['feature', 'broken', 'setup', 'testing', 'other'] as const;

export type FeedbackReason = (typeof FeedbackReasons)[number];

const FeedbackReasonLabels = {
	feature: `${Root}:feedbackReasonFeature`,
	broken: `${Root}:feedbackReasonBroken`,
	setup: `${Root}:feedbackReasonSetup`,
	testing: `${Root}:feedbackReasonTesting`,
	other: `${Root}:feedbackReasonOther`
} as const satisfies Record<FeedbackReason, string>;

export const FeedbackReasonInputId = 'reason';
export const FeedbackDetailsInputId = 'details';

/** The most a member can write in the details of the feedback. */
const FeedbackDetailsMaximum = 1000;

/**
 * What a component of the feedback does: `open` is the button of the goodbye, `submit` the form it opens.
 */
export type GuildFeedbackVerb = 'open' | 'submit';

export interface GuildFeedbackAction {
	/** The server that removed the bot. */
	readonly guildId: Snowflake;
	readonly verb: GuildFeedbackVerb;
}

/**
 * Builds the custom ID of a component of the feedback, `guildFeedback.<guildId>.<verb>`.
 */
export function encodeGuildFeedbackId(action: GuildFeedbackAction): string {
	return encodeCustomId(GuildFeedbackHandlerName, action.guildId, action.verb);
}

/**
 * Reads what {@linkcode encodeGuildFeedbackId} wrote from the content the framework parsed out of a custom ID.
 *
 * @returns The action, or `null` when the custom ID is not one of the feedback.
 */
export function decodeGuildFeedbackId(content: unknown): GuildFeedbackAction | null {
	const decoded = decodeCustomIdContent(content);
	if (decoded === null || (decoded.action !== 'open' && decoded.action !== 'submit')) return null;
	return { guildId: decoded.sessionId, verb: decoded.action };
}

export function isFeedbackReason(value: unknown): value is FeedbackReason {
	return FeedbackReasons.includes(value as FeedbackReason);
}

/**
 * The direct message a server's owner gets when the bot is removed from it: a goodbye and a button that asks why.
 */
export function renderGoodbye(t: Translator, guild: { readonly id: Snowflake; readonly name: string }): RESTPostAPIChannelMessageJSONBody {
	return {
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] },
		components: [
			{
				type: ComponentType.Container,
				components: [
					{
						type: ComponentType.TextDisplay,
						content: `### ${t(`${Root}:goodbyeTitle`)}\n${t(`${Root}:goodbyeBody`, { name: escapeMarkdown(guild.name) })}`
					}
				]
			},
			{
				type: ComponentType.ActionRow,
				components: [
					{
						type: ComponentType.Button,
						style: ButtonStyle.Secondary,
						label: t(`${Root}:goodbyeButton`),
						custom_id: encodeGuildFeedbackId({ guildId: guild.id, verb: 'open' })
					}
				]
			}
		]
	};
}

/**
 * The form the button of the goodbye opens: one reason to pick, and details to write if they want.
 */
export function renderFeedbackModal(t: Translator, guildId: Snowflake): APIModalInteractionResponseCallbackData {
	return {
		custom_id: encodeGuildFeedbackId({ guildId, verb: 'submit' }),
		title: t(`${Root}:feedbackTitle`),
		components: [
			{
				type: ComponentType.Label,
				label: t(`${Root}:feedbackReasonLabel`),
				component: {
					type: ComponentType.RadioGroup,
					custom_id: FeedbackReasonInputId,
					required: true,
					options: FeedbackReasons.map((reason) => ({ value: reason, label: t(FeedbackReasonLabels[reason]) }))
				}
			},
			{
				type: ComponentType.Label,
				label: t(`${Root}:feedbackDetailsLabel`),
				component: {
					type: ComponentType.TextInput,
					custom_id: FeedbackDetailsInputId,
					style: TextInputStyle.Paragraph,
					required: false,
					max_length: FeedbackDetailsMaximum,
					placeholder: t(`${Root}:feedbackDetailsPlaceholder`)
				}
			}
		]
	};
}

/**
 * The text of the feedback in Sentry: the reason, then what they wrote.
 */
export function formatFeedbackMessage(reason: FeedbackReason, details: string): string {
	return details === '' ? `Reason: ${reason}` : `Reason: ${reason}\n\n${details}`;
}

/**
 * Says goodbye to the owner of a server that removed the bot, in a direct message that asks why.
 *
 * @remarks The bot left the server, so it cannot read its audit log to know who removed it, and Discord lets it write
 * only to a user it still shares a server with: an owner it shares none with gets nothing.
 *
 * @returns Whether the goodbye was sent.
 */
export async function sayGoodbye(guild: Guild): Promise<boolean> {
	// Several processes can see the same guild go, only the first one to claim it writes:
	if (!(await claimOnce(`setup-goodbye:${guild.id}`, GoodbyeClaimSeconds))) {
		container.logger.debug(`[Setup] Not saying goodbye to ${guild.id}: another process did`);
		return false;
	}

	const { api } = container.gatewayClient;
	const channel = await resolveOnErrorCodes(api.users.createDM(guild.ownerId), RESTJSONErrorCodes.CannotSendMessagesToThisUser);
	if (channel === null) {
		container.logger.debug(`[Setup] Could not say goodbye to the owner of ${guild.id}: they take no direct messages from the bot`);
		return false;
	}

	const t = createTranslator(await fetchT(guild));
	const sent = await resolveOnErrorCodes(
		api.channels.createMessage(channel.id, renderGoodbye(t, guild)),
		RESTJSONErrorCodes.CannotSendMessagesToThisUser
	);
	container.logger.debug(`[Setup] ${sent === null ? 'Could not say' : 'Said'} goodbye to the owner of ${guild.id}`);
	return sent !== null;
}
