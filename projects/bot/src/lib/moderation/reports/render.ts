import type { Translator } from '#lib/structures/commands/utils';
import { formatGuildTimestamp } from '#utils/functions';
import { encodeReportId, ReportModerationVerbs, type ReportModerationVerb, type ReportVerb } from '#lib/moderation/reports/ids';
import { Emojis, getEmojiComponent, type EmojiKey } from '#utils/emojis';
import type { ReportSubject } from '#lib/moderation/reports/pending';
import { MaximumCaseStaffNoteLength } from '#lib/moderation/caseEdits';
import { channelMention, hyperlink, messageLink, roleMention, userMention } from '@discordjs/formatters';
import { cutText } from '@sapphire/utilities';
import {
	ButtonStyle,
	ComponentType,
	MessageFlags,
	SeparatorSpacingSize,
	TextInputStyle,
	type APIActionRowComponent,
	type APIButtonComponent,
	type APIComponentInContainer,
	type APICheckboxGroupOption,
	type APILabelComponent,
	type APIMessageTopLevelComponent,
	type APIModalInteractionResponseCallbackData,
	type RESTPostAPIChannelMessageJSONBody,
	type Snowflake
} from 'discord-api-types/v10';
import type { Report } from 'wolfstar-database';

const AccentColor = 0xed4245;
const ClosedAccentColor = 0x4f545c;

/**
 * The longest reason a report or a moderation action taken from one has.
 */
export const ReportReasonMaximumLength = 500;

/**
 * How much of a reported message a report keeps and quotes.
 */
export const ReportContentMaximumLength = 1000;

/**
 * The custom IDs of the inputs of the modals of the reports.
 */
export const ReportReasonInputId = 'reason';
export const ReportDurationInputId = 'duration';
export const ReportActionInputId = 'action';
export const ReportStaffNoteInputId = 'note';
export const ReportOptionsInputId = 'options';

/**
 * The options of the checkbox group of the modals of a report: tell the member in a direct message, delete the
 * reported message, and block who made the report.
 */
export const ReportOptions = { Notify: 'notify', Delete: 'delete', Block: 'block' } as const;

/**
 * Renders the report the moderators get, as one block: the title with the number of the report, who is reported, why
 * and, for a message, where it is and what it said, next to the avatar of the reported member; who reported it and when
 * under it, as small text; then the buttons.
 *
 * @remarks `Take Action` opens one modal that picks the action, its duration, its reason, the note of the moderators,
 * and whether the member is told and the message deleted; `Dismiss` closes the report, through a modal that offers to
 * delete the message or block who reported when there is one of them to do; `History` lists the cases of the member.
 *
 * @param t - The function to translate with, in the language of the guild.
 * @param report - The report.
 * @param roleId - The role to mention with the report, if any.
 * @param options - The avatar of the reported member, and the `time-format` of the guild.
 */
export function renderReport(
	t: Translator,
	report: Report,
	roleId: Snowflake | null,
	options: { avatarUrl?: string | null; timeFormat?: string } = {}
): Pick<RESTPostAPIChannelMessageJSONBody, 'components' | 'flags' | 'allowed_mentions'> {
	const hasMessage = report.channelId !== null && report.messageId !== null;
	const id = (verb: ReportVerb) => encodeReportId({ verb, id: report.id, messageId: null, submit: false });

	const title = `## ${Emojis.ModuleReports} ${t('commands/report:title', { id: report.id })}`;
	const fields = [
		t('commands/report:fieldReported', { mention: userMention(report.targetId), tag: report.targetTag }),
		t('commands/report:fieldReason', { reason: cutText(report.reason, ReportReasonMaximumLength) })
	];
	if (hasMessage) {
		const link = hyperlink(t('commands/report:fieldMessageLink'), messageLink(report.channelId!, report.messageId!, report.guildId));
		fields.push(t('commands/report:fieldMessage', { link, channel: channelMention(report.channelId!) }));
	}

	const summary = [
		{ type: ComponentType.TextDisplay as const, content: title },
		{ type: ComponentType.TextDisplay as const, content: fields.join('\n') }
	];
	const content: APIComponentInContainer[] = options.avatarUrl
		? [{ type: ComponentType.Section, components: summary, accessory: { type: ComponentType.Thumbnail, media: { url: options.avatarUrl } } }]
		: summary;

	if (hasMessage) {
		const text = (report.content ?? '').trim();
		const lines = [
			t('commands/report:fieldContent', {
				content: text.length === 0 ? t('commands/report:fieldContentEmpty') : quote(cutText(text, ReportContentMaximumLength))
			})
		];
		if (report.attachments.length > 0) {
			lines.push(
				t('commands/report:fieldMedia', { media: report.attachments.map((url, index) => hyperlink(String(index + 1), url)).join(' · ') })
			);
		}
		content.push({ type: ComponentType.TextDisplay, content: lines.join('\n') });
	}

	// The moderators are not told who made an anonymous report, the database is:
	const time = formatGuildTimestamp(Math.floor(report.createdAt / 1000), options.timeFormat);
	const reportedBy = report.anonymous
		? t('commands/report:reportedByAnonymous', { time })
		: t('commands/report:reportedBy', { mention: userMention(report.reporterId), time });

	const buttons: APIButtonComponent[] = [
		button(id('action'), t('commands/report:buttonTakeAction'), ButtonStyle.Danger, 'Moderator'),
		button(id('dismiss'), t('commands/report:buttonDismiss'), ButtonStyle.Secondary, 'Checked'),
		button(id('history'), t('commands/report:buttonHistory'), ButtonStyle.Secondary, 'History')
	];
	if (hasMessage) {
		buttons.push({
			type: ComponentType.Button,
			style: ButtonStyle.Link,
			url: messageLink(report.channelId!, report.messageId!, report.guildId),
			label: cutText(t('commands/report:buttonJump'), 80)
		});
	}

	const components: APIMessageTopLevelComponent[] = [];
	// The mention is outside of the container, so the report reads the same once it is closed:
	if (roleId !== null) components.push({ type: ComponentType.TextDisplay, content: roleMention(roleId) });
	components.push({
		type: ComponentType.Container,
		accent_color: AccentColor,
		components: [
			...content,
			{ type: ComponentType.Separator, divider: true, spacing: SeparatorSpacingSize.Small },
			{ type: ComponentType.TextDisplay, content: `-# ${reportedBy}` },
			{ type: ComponentType.ActionRow, components: buttons } satisfies APIActionRowComponent<APIButtonComponent>
		]
	});

	return {
		components,
		flags: MessageFlags.IsComponentsV2,
		// Only the role is notified: the users are mentioned to be clickable, and what was quoted mentions nobody.
		allowed_mentions: { parse: [], roles: roleId === null ? [] : [roleId] }
	};
}

/**
 * Closes a report: its buttons are removed and what was done with it is written under it.
 *
 * @param components - The components of the message of the report.
 * @param status - What was done with the report, and by whom, a line each.
 */
export function closeReport(components: readonly APIMessageTopLevelComponent[], status: string): APIMessageTopLevelComponent[] {
	return components.map((component) =>
		component.type === ComponentType.Container
			? {
					...component,
					accent_color: ClosedAccentColor,
					components: [
						...component.components.filter((child) => child.type !== ComponentType.ActionRow),
						{ type: ComponentType.Separator, divider: true, spacing: SeparatorSpacingSize.Small },
						{ type: ComponentType.TextDisplay, content: status }
					]
				}
			: component
	);
}

/**
 * The modal a member writes the reason of their report in.
 *
 * @param t - The function to translate with, in the language of the member.
 * @param subject - What is reported.
 */
export function renderReportModal(t: Translator, subject: ReportSubject): APIModalInteractionResponseCallbackData {
	const { message } = subject;
	return {
		custom_id: encodeReportId({ verb: 'new', id: subject.targetId, messageId: message?.id ?? null, submit: true }),
		title: cutText(t(message === null ? 'commands/report:modalTitleUser' : 'commands/report:modalTitleMessage'), 45),
		components: [
			label(t('commands/report:modalReasonLabel'), undefined, {
				type: ComponentType.TextInput,
				custom_id: ReportReasonInputId,
				style: TextInputStyle.Paragraph,
				placeholder: t('commands/report:modalReasonPlaceholder'),
				required: true,
				min_length: 5,
				max_length: ReportReasonMaximumLength
			})
		]
	};
}

const ReportActionLabelKeys = {
	warn: 'commands/report:actionWarn',
	timeout: 'commands/report:actionTimeout',
	mute: 'commands/report:actionMute',
	kick: 'commands/report:actionKick',
	softban: 'commands/report:actionSoftban',
	ban: 'commands/report:actionBan',
	note: 'commands/report:actionNote'
} as const satisfies Record<ReportModerationVerb, string>;

/**
 * The modal of `Take Action`: the action, how long it lasts, its reason, which starts as the reason of the report, the
 * note of the moderators, and whether the member is told and the reported message deleted. It holds the five
 * components a modal can.
 *
 * @param t - The function to translate with, in the language of the moderator.
 * @param report - The report.
 * @param notify - Whether the member is told by default, `messages.moderation-dm` of the guild.
 */
export function renderReportActionModal(t: Translator, report: Report, notify: boolean): APIModalInteractionResponseCallbackData {
	const hasMessage = report.channelId !== null && report.messageId !== null;
	const options: APICheckboxGroupOption[] = [
		{ value: ReportOptions.Notify, label: cutText(t('commands/report:optionNotify'), 100), default: notify }
	];
	if (hasMessage) options.push({ value: ReportOptions.Delete, label: cutText(t('commands/report:optionDelete'), 100) });

	return {
		custom_id: encodeReportId({ verb: 'action', id: report.id, messageId: null, submit: true }),
		title: cutText(t('commands/report:actionTitle', { id: report.id }), 45),
		components: [
			label(t('commands/report:actionTypeLabel'), undefined, {
				type: ComponentType.RadioGroup,
				custom_id: ReportActionInputId,
				required: true,
				options: ReportModerationVerbs.map((verb) => ({ value: verb, label: t(ReportActionLabelKeys[verb]) }))
			}),
			label(t('commands/report:actionDurationLabel'), t('commands/report:actionDurationDescription'), {
				type: ComponentType.TextInput,
				custom_id: ReportDurationInputId,
				style: TextInputStyle.Short,
				required: false,
				placeholder: cutText(t('commands/report:actionDurationPlaceholder'), 100),
				max_length: 32
			}),
			label(t('commands/report:actionReasonLabel'), t('commands/report:actionReasonDescription'), {
				type: ComponentType.TextInput,
				custom_id: ReportReasonInputId,
				style: TextInputStyle.Paragraph,
				required: false,
				max_length: ReportReasonMaximumLength,
				value: cutText(report.reason, ReportReasonMaximumLength)
			}),
			label(t('commands/report:actionStaffNoteLabel'), t('commands/report:actionStaffNoteDescription'), {
				type: ComponentType.TextInput,
				custom_id: ReportStaffNoteInputId,
				style: TextInputStyle.Paragraph,
				required: false,
				max_length: MaximumCaseStaffNoteLength
			}),
			label(t('commands/report:optionsLabel'), undefined, {
				type: ComponentType.CheckboxGroup,
				custom_id: ReportOptionsInputId,
				required: false,
				min_values: 0,
				max_values: options.length,
				options
			})
		]
	};
}

/**
 * The options of `Dismiss`: delete the reported message, and block who made the report. Empty when there is neither
 * to offer, and the report is then dismissed with no modal.
 *
 * @param t - The function to translate with, in the language of the moderator.
 * @param report - The report.
 * @param reporterBlocked - Whether who made the report is blocked from reporting already.
 */
export function getReportDismissOptions(t: Translator, report: Report, reporterBlocked: boolean): APICheckboxGroupOption[] {
	const options: APICheckboxGroupOption[] = [];
	if (report.channelId !== null && report.messageId !== null) {
		options.push({ value: ReportOptions.Delete, label: cutText(t('commands/report:optionDelete'), 100) });
	}
	if (!reporterBlocked) {
		options.push({
			value: ReportOptions.Block,
			label: cutText(t('commands/report:optionBlock'), 100),
			description: cutText(t('commands/report:optionBlockDescription'), 100)
		});
	}
	return options;
}

/**
 * The modal of `Dismiss`, which closes the report with no action and does what was ticked of its options.
 *
 * @param t - The function to translate with, in the language of the moderator.
 * @param report - The report.
 * @param options - What it offers, see {@linkcode getReportDismissOptions}.
 */
export function renderReportDismissModal(t: Translator, report: Report, options: APICheckboxGroupOption[]): APIModalInteractionResponseCallbackData {
	return {
		custom_id: encodeReportId({ verb: 'dismiss', id: report.id, messageId: null, submit: true }),
		title: cutText(t('commands/report:dismissTitle', { id: report.id }), 45),
		components: [
			label(t('commands/report:optionsLabel'), t('commands/report:dismissOptionsDescription'), {
				type: ComponentType.CheckboxGroup,
				custom_id: ReportOptionsInputId,
				required: false,
				min_values: 0,
				max_values: options.length,
				options
			})
		]
	};
}

/**
 * Quotes a text, so what a member wrote cannot be read as part of the report.
 */
function quote(content: string) {
	return content
		.split('\n')
		.map((line) => `> ${line}`)
		.join('\n');
}

function button(customId: string, text: string, style: ButtonStyle.Danger | ButtonStyle.Secondary, emoji: EmojiKey): APIButtonComponent {
	return { type: ComponentType.Button, custom_id: customId, label: cutText(text, 80), style, emoji: getEmojiComponent(emoji) };
}

function label(text: string, description: string | undefined, component: APILabelComponent['component']): APILabelComponent {
	const entry: APILabelComponent = { type: ComponentType.Label, label: cutText(text, 45), component };
	if (description !== undefined) entry.description = cutText(description, 100);
	return entry;
}
