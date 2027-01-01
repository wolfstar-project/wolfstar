import type { VerificationSignals } from '#lib/verification/conditions';
import { getVerificationEmojiChallenge } from '#lib/verification/flow';
import { encodeVerificationMemberId } from '#lib/verification/ids';
import { renderVerificationSignals, VerificationEventsRoot } from '#lib/verification/log';
import type { VerificationOutcome } from '#lib/verification/log';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { Colors } from '#utils/constants';
import { getWebsiteUrl } from '#utils/website';
import { messageLink, userMention } from '@discordjs/formatters';
import { cutText } from '@sapphire/utilities';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';
import { ButtonStyle, ComponentType, MessageFlags, TextInputStyle } from 'discord-api-types/v10';
import type {
	APIInteractionResponseCallbackData,
	APIModalInteractionResponseCallbackData,
	RESTPostAPIChannelMessageJSONBody,
	Snowflake
} from 'discord-api-types/v10';
import { MaximumVerificationAnswerLength } from 'wolfstar-database';
import type { VerificationMember, VerificationMessage, VerificationStage } from 'wolfstar-database';

const Root = VerificationEventsRoot;

/**
 * The custom ID of the text input of the modal of a `Question` stage.
 */
export const VerificationAnswerInputId = 'answer';

/**
 * Builds the verification message the bot posts in the guild: what to do, and the button every stage starts from.
 *
 * @param t - The function to translate with, in the language of the guild.
 * @param guildId - The guild.
 */
export function renderVerificationMessage(t: TFunction<AnyNamespace>, guildId: Snowflake) {
	return {
		components: [
			{
				type: ComponentType.Container,
				accent_color: Colors.Green,
				components: [{ type: ComponentType.TextDisplay, content: `## ${t(`${Root}:messageTitle`)}\n${t(`${Root}:messageDescription`)}` }]
			},
			{
				type: ComponentType.ActionRow,
				components: [
					{
						type: ComponentType.Button,
						style: ButtonStyle.Success,
						label: t(`${Root}:messageButton`),
						custom_id: encodeVerificationMemberId({ verb: 'start', guildId })
					}
				]
			}
		],
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] }
	} satisfies RESTPostAPIChannelMessageJSONBody;
}

/**
 * Builds the private answer of an `Emoji` stage: the emoji the member is asked for, and the buttons to pick it from.
 *
 * @param t - The function to translate with, in the language of the member.
 * @param stage - The stage.
 * @param row - The member's row, whose stage and attempts pick the emojis.
 * @param notice - A line above the challenge, such as the attempts left after a wrong answer.
 */
export function renderVerificationEmojiChallenge(
	t: Translator,
	stage: VerificationStage,
	row: Pick<VerificationMember, 'id' | 'stageId' | 'attempts'>,
	notice: string | null = null
): APIInteractionResponseCallbackData {
	const { target, options } = getVerificationEmojiChallenge(row);
	const asked = options[target];
	const text = [
		`### ${stage.name}`,
		...(notice === null ? [] : [notice]),
		t(`${Root}:emojiPrompt`, { name: t(`${Root}:emoji${capitalize(asked.name)}` as TranslationKey) })
	].join('\n');

	return {
		components: [
			{ type: ComponentType.Container, accent_color: Colors.Blue, components: [{ type: ComponentType.TextDisplay, content: text }] },
			{
				type: ComponentType.ActionRow,
				components: options.map((option, index) => ({
					type: ComponentType.Button,
					style: ButtonStyle.Secondary,
					emoji: { name: option.emoji },
					custom_id: encodeVerificationMemberId({ verb: 'emoji', rowId: row.id, stageId: stage.id, attempts: row.attempts, index })
				}))
			}
		],
		flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] }
	};
}

function capitalize(text: string) {
	return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/**
 * Builds the modal of a `Question` stage: the whole question as text, and the input of the answer.
 */
export function renderVerificationQuestionModal(
	t: Translator,
	stage: VerificationStage,
	row: Pick<VerificationMember, 'id' | 'stageId' | 'attempts'>
): APIModalInteractionResponseCallbackData {
	return {
		custom_id: encodeVerificationMemberId({ verb: 'answer', rowId: row.id, stageId: stage.id, attempts: row.attempts }),
		title: cutText(stage.name, 45),
		components: [
			{ type: ComponentType.TextDisplay, content: stage.question ?? '' },
			{
				type: ComponentType.Label,
				label: cutText(t(`${Root}:questionLabel`), 45),
				component: {
					type: ComponentType.TextInput,
					custom_id: VerificationAnswerInputId,
					style: TextInputStyle.Short,
					required: true,
					max_length: MaximumVerificationAnswerLength
				}
			}
		]
	};
}

/**
 * A button under a private answer of the members' side: `Continue` to the next stage or `Answer again` (an action of
 * the bot), or the link to the page of a `Trust` or a `Captcha` stage on the website.
 */
export type VerificationNoticeButton =
	| { readonly kind: 'Action'; readonly label: string; readonly customId: string }
	| { readonly kind: 'Link'; readonly label: string; readonly url: string };

/**
 * The page of the website where a member passes a `Trust` or a `Captcha` stage: it shows the stage they are on.
 */
export function getVerificationPageUrl(guildId: Snowflake) {
	return `${getWebsiteUrl()}/verify/${guildId}`;
}

/**
 * Where a member passes a stage: the page of the website for a `Trust` or a `Captcha` one, the verification message of
 * the guild for the others. The page also tells them to press the button, when the guild has no message.
 */
export function getVerificationStageUrl(
	guildId: Snowflake,
	stage: Pick<VerificationStage, 'challenge'>,
	message: Pick<VerificationMessage, 'channelId' | 'messageId'>
): string {
	if (stage.challenge === 'Trust' || stage.challenge === 'Captcha') {
		return getVerificationPageUrl(guildId);
	}
	if (message.channelId === null || message.messageId === null) {
		return getVerificationPageUrl(guildId);
	}
	return messageLink(message.channelId, message.messageId, guildId);
}

function renderNoticeButton(button: VerificationNoticeButton) {
	const label = cutText(button.label, 80);
	return button.kind === 'Link'
		? { type: ComponentType.Button as const, style: ButtonStyle.Link as const, label, url: button.url }
		: { type: ComponentType.Button as const, style: ButtonStyle.Primary as const, label, custom_id: button.customId };
}

/**
 * Builds a private answer of the members' side: a line of text, with a button when there is something to do next.
 */
export function renderVerificationNotice(content: string, button: VerificationNoticeButton | null = null) {
	return {
		content,
		components:
			button === null
				? []
				: [
						{
							type: ComponentType.ActionRow,
							components: [renderNoticeButton(button)]
						}
					],
		flags: MessageFlags.Ephemeral,
		allowed_mentions: { parse: [] }
	} satisfies APIInteractionResponseCallbackData;
}

/**
 * Builds what the private answer of an `Emoji` stage becomes once it is over: a message of components stays one, so
 * the text is in a container.
 */
export function renderVerificationNoticeUpdate(content: string, button: VerificationNoticeButton | null = null): APIInteractionResponseCallbackData {
	return {
		components: [
			{ type: ComponentType.Container, components: [{ type: ComponentType.TextDisplay, content }] },
			...(button === null
				? []
				: [
						{
							type: ComponentType.ActionRow as const,
							components: [renderNoticeButton(button)]
						}
					])
		],
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] }
	};
}

/**
 * Builds the alert of a rule to the moderators, in the channel the rule names.
 */
export function renderVerificationAlert(
	t: TFunction<AnyNamespace>,
	userId: Snowflake,
	rules: ReadonlyArray<string>,
	signals: VerificationSignals
): RESTPostAPIChannelMessageJSONBody {
	return {
		content: t(`${Root}:alert`, { user: userMention(userId), id: userId, rules, signals: renderVerificationSignals(t, signals) }),
		allowed_mentions: { parse: [] }
	};
}

/**
 * What the direct message to a member a rule matched tells them about.
 */
export interface VerificationDirectMessage {
	/** The name of the server. */
	server: string;
	/** What the server wrote, `{server}` being its name, or `null` for the default text. */
	content: string | null;
	outcome: VerificationOutcome['kind'];
	/** Where the member passes their stage, when they are held. */
	verifyUrl: string | null;
	/** The page that appeals a ban, when the server takes the appeals of the bans. */
	appealUrl: string | null;
}

/**
 * The placeholder of the direct message a server writes, which is replaced with its name.
 */
const ServerPlaceholder = '{server}';

/**
 * Builds the one direct message a member a rule matched gets: the text of the server, or the default one, then how to be
 * let in, or what was done to them.
 */
export function renderVerificationDirectMessage(t: TFunction<AnyNamespace>, message: VerificationDirectMessage): string {
	const lines = [
		message.content === null
			? t(message.outcome === 'None' ? `${Root}:directMessageNotice` : `${Root}:directMessageStopped`, { server: message.server })
			: message.content.replaceAll(ServerPlaceholder, message.server)
	];

	if (message.outcome === 'Held' && message.verifyUrl !== null) {
		lines.push(t(`${Root}:directMessageHeld`, { url: message.verifyUrl }));
	}
	if (message.outcome === 'Kicked') {
		lines.push(t(`${Root}:directMessageKicked`));
	}
	if (message.outcome === 'Banned') {
		lines.push(t(`${Root}:directMessageBanned`));
		if (message.appealUrl !== null) {
			lines.push(t(`${Root}:directMessageAppeal`, { url: message.appealUrl }));
		}
	}

	return lines.join('\n\n');
}
