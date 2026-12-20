import type { Translator } from '#lib/structures/commands/utils';
import { formatGuildTimestamp } from '#utils/functions';
import { encodeReportId, ReportModerationVerbs, type ReportModerationVerb, type ReportVerb } from '#lib/moderation/reports/ids';
import { Emojis, getEmojiComponent, type EmojiKey } from '#utils/emojis';
import type { ReportSubject } from '#lib/moderation/reports/pending';
import { MaximumCaseStaffNoteLength } from '#lib/moderation/caseEdits';
import { Colors } from '#utils/constants';
import { channelMention, hyperlink, messageLink, roleMention, userMention } from '@discordjs/formatters';
import { cutText } from '@sapphire/utilities';
import {
	ButtonStyle,
	ComponentType,
	MenuActionItemStyle,
	MessageFlags,
	SeparatorSpacingSize,
	TextInputStyle,
	type APIActionRowComponent,
	type APIButtonComponent,
	type APIComponentInContainer,
	type APICheckboxGroupOption,
	type APILabelComponent,
	type APIMenuActionItemComponent,
	type APIMessageTopLevelComponent,
	type APIModalInteractionResponseCallbackData,
	type APIOverflowMenuComponent,
	type APISectionComponent,
	type APITextDisplayComponent,
	type RESTPostAPIChannelMessageJSONBody,
	type Snowflake
} from 'discord-api-types/v10';
import { MaximumReportNoteLength } from 'wolfstar-database';
import type { Report, ReportNote } from 'wolfstar-database';

const AccentColor = 0xed4245;
const ClosedAccentColor = 0x4f545c;
const WarningAccentColor = Colors.Yellow;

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
 * delete the message or block who reported when there is one of them to do; `Claim` claims the report, or releases
 * it for who holds the claim; `History` lists the cases of the member. The footer says who claimed the report, who
 * opened it again and how many notes it has, next to the menu of {@linkcode getReportMenu}.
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
	options: ReportRenderOptions = {}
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
		button(
			id('claim'),
			t(report.claimedBy === null ? 'commands/report:buttonClaim' : 'commands/report:buttonClaimed'),
			ButtonStyle.Secondary,
			'Lock'
		),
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
			renderReportFooter(t, report, reportedBy, options),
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
 * The IDs of the components of the message of a report that are found again to be changed. Discord numbers the
 * components that have none from 1, in a message of a few dozen, so these are far above them.
 *
 * - The footer: the Section with who reported, what the moderators did with the report, and the menu.
 * - The tracking: the line of that Section that says who claimed the report, who opened it again and how many notes it has.
 */
export const ReportFooterComponentId = 1001;
const ReportTrackingComponentId = 1002;

/**
 * The custom ID of the input of the modal of a new note.
 */
export const ReportNoteContentInputId = 'content';

/**
 * How the message of a report is rendered, besides the report itself.
 */
export interface ReportRenderOptions {
	/** The avatar of the reported member, next to who is reported. */
	avatarUrl?: string | null;
	/** The `time-format` of the guild. */
	timeFormat?: string;
	/** How many notes the report has, which the message counts. */
	noteCount?: number;
}

/**
 * The footer of a report: who reported it and when, the line of {@linkcode renderReportTracking} when there is one, and
 * the menu of the report.
 */
function renderReportFooter(t: Translator, report: Report, reportedBy: string, options: ReportRenderOptions): APISectionComponent {
	const components: APITextDisplayComponent[] = [{ type: ComponentType.TextDisplay, content: `-# ${reportedBy}` }];
	const tracking = renderReportTracking(t, report, options.noteCount ?? 0, options.timeFormat);
	if (tracking !== null) components.push({ type: ComponentType.TextDisplay, id: ReportTrackingComponentId, content: tracking });

	return { type: ComponentType.Section, id: ReportFooterComponentId, components, accessory: getReportMenu(t, report) };
}

/**
 * The line that says who claimed a report and when, who opened it again after it was dismissed, and how many notes the
 * moderators wrote on it, as small text. What the notes say is never shown there.
 *
 * @returns The line, or `null` when there is nothing to say.
 */
export function renderReportTracking(
	t: Translator,
	report: Pick<Report, 'claimedBy' | 'claimedAt' | 'reopenedBy' | 'reopenedAt' | 'createdAt'>,
	noteCount: number,
	timeFormat?: string
): string | null {
	const time = (milliseconds: number | null) => formatGuildTimestamp(Math.floor((milliseconds ?? report.createdAt) / 1000), timeFormat);
	const parts: string[] = [];
	if (report.claimedBy !== null) {
		parts.push(t('commands/report:trackingClaimed', { moderator: userMention(report.claimedBy), time: time(report.claimedAt) }));
	}
	if (report.reopenedBy !== null) {
		parts.push(t('commands/report:trackingReopened', { moderator: userMention(report.reopenedBy), time: time(report.reopenedAt) }));
	}
	if (noteCount > 0) {
		parts.push(t('commands/report:trackingNotes', { count: noteCount }));
	}

	return parts.length === 0 ? null : `-# ${parts.join(' · ')}`;
}

/**
 * The menu of a report, which stays when it is closed: add a note, read the notes, and open a dismissed report again.
 * An actioned report has a case, which opening it again would not undo, so it is not offered.
 */
export function getReportMenu(t: Translator, report: Pick<Report, 'id' | 'status'>): APIOverflowMenuComponent {
	const item = (verb: ReportVerb, text: string, description: string, emoji: EmojiKey): APIMenuActionItemComponent => ({
		type: ComponentType.MenuActionItem,
		style: MenuActionItemStyle.Default,
		custom_id: encodeReportId({ verb, id: report.id, messageId: null, submit: false }),
		label: cutText(text, 80),
		description: cutText(description, 100),
		emoji: getEmojiComponent(emoji)
	});

	const items = [
		item('note', t('commands/report:menuNoteLabel'), t('commands/report:menuNoteDescription'), 'Note'),
		item('notes', t('commands/report:menuNotesLabel'), t('commands/report:menuNotesDescription'), 'Chat')
	];
	if (report.status === 'Dismissed') {
		items.push(item('reopen', t('commands/report:menuReopenLabel'), t('commands/report:menuReopenDescription'), 'Refresh'));
	}

	return { type: ComponentType.OverflowMenu, groups: [{ label: cutText(t('commands/report:menuGroup'), 80), components: items }] };
}

/**
 * Closes a report: its buttons are removed and what was done with it is written under it.
 *
 * @param components - The components of the message of the report.
 * @param status - What was done with the report, and by whom, a line each.
 * @param menu - The menu the closed report has, {@linkcode getReportMenu}. A report sent before the menu has none,
 * and gets none.
 */
export function closeReport(
	components: readonly APIMessageTopLevelComponent[],
	status: string,
	menu?: APIOverflowMenuComponent
): APIMessageTopLevelComponent[] {
	return components.map((component) =>
		component.type === ComponentType.Container
			? {
					...component,
					accent_color: ClosedAccentColor,
					components: [
						...component.components
							.filter((child) => child.type !== ComponentType.ActionRow)
							.map((child) => (menu !== undefined && isReportFooter(child) ? { ...child, accessory: menu } : child)),
						{ type: ComponentType.Separator, divider: true, spacing: SeparatorSpacingSize.Small },
						{ type: ComponentType.TextDisplay, content: status }
					]
				}
			: component
	);
}

/**
 * Writes the line of {@linkcode renderReportTracking} again in the message of a report, which is how a closed report
 * shows a new note: its status is only in its message, so it is not rendered again. A report sent before the footer had
 * an ID is left as it is.
 *
 * @param tracking - The line, `null` to remove it.
 */
export function updateReportTracking(components: readonly APIMessageTopLevelComponent[], tracking: string | null): APIMessageTopLevelComponent[] {
	return components.map((component) =>
		component.type === ComponentType.Container
			? {
					...component,
					components: component.components.map((child) => {
						if (!isReportFooter(child)) return child;

						const lines: APITextDisplayComponent[] = child.components.filter((line) => line.id !== ReportTrackingComponentId);
						if (tracking !== null) lines.push({ type: ComponentType.TextDisplay, id: ReportTrackingComponentId, content: tracking });
						return { ...child, components: lines };
					})
				}
			: component
	);
}

/**
 * What the message of a report was sent with that the report does not keep.
 */
export interface ReportMessageParts {
	roleId: Snowflake | null;
	avatarUrl: string | null;
}

/**
 * Reads what the message of a report was sent with that the report does not keep: the role it mentions and the avatar
 * of the reported member, so the message rendered again is the one the moderators saw.
 */
export function readReportMessageParts(components: readonly APIMessageTopLevelComponent[]): ReportMessageParts {
	let roleId: Snowflake | null = null;
	let avatarUrl: string | null = null;
	for (const component of components) {
		if (component.type === ComponentType.TextDisplay) {
			roleId ??= /^<@&(\d{17,20})>$/.exec(component.content)?.[1] ?? null;
		} else if (component.type === ComponentType.Container) {
			for (const child of component.components) {
				if (child.type === ComponentType.Section && child.accessory.type === ComponentType.Thumbnail) {
					avatarUrl ??= child.accessory.media.url;
				}
			}
		}
	}

	return { roleId, avatarUrl };
}

/**
 * The modal of `Add note`, which takes what a moderator writes on a report.
 *
 * @param t - The function to translate with, in the language of the moderator.
 * @param report - The report.
 */
export function renderReportNoteModal(t: Translator, report: Pick<Report, 'id'>): APIModalInteractionResponseCallbackData {
	return {
		custom_id: encodeReportId({ verb: 'note', id: report.id, messageId: null, submit: true }),
		title: cutText(t('commands/report:noteTitle', { id: report.id }), 45),
		components: [
			label(t('commands/report:noteLabel'), t('commands/report:noteDescription'), {
				type: ComponentType.TextInput,
				custom_id: ReportNoteContentInputId,
				style: TextInputStyle.Paragraph,
				required: true,
				max_length: MaximumReportNoteLength
			})
		]
	};
}

/**
 * The notes of a report, newest first, as the moderator who asked sees them. What does not fit in a message is counted,
 * and the dashboard lists every note.
 *
 * @param t - The function to translate with, in the language of the moderator.
 * @param report - The report.
 * @param notes - Its notes, oldest first, as they are read.
 * @param timeFormat - The `time-format` of the guild.
 */
export function renderReportNotes(
	t: Translator,
	report: Pick<Report, 'id'>,
	notes: readonly ReportNote[],
	timeFormat?: string
): Pick<RESTPostAPIChannelMessageJSONBody, 'components' | 'flags' | 'allowed_mentions'> {
	const title = `### ${Emojis.Chat} ${t('commands/report:notesTitle', { id: report.id })}`;
	const entries: string[] = [];
	let length = title.length;
	let hidden = 0;
	for (const note of [...notes].reverse()) {
		const time = formatGuildTimestamp(Math.floor(note.createdAt / 1000), timeFormat);
		const entry = `${quote(note.content)}\n-# ${t('commands/report:notesEntry', { author: userMention(note.authorId), time })}`;
		if (length + entry.length + 2 > ReportNotesMaximumLength) {
			hidden = notes.length - entries.length;
			break;
		}

		entries.push(entry);
		length += entry.length + 2;
	}

	const lines = entries.length === 0 ? [t('commands/report:notesEmpty')] : entries;
	if (hidden > 0) lines.push(`-# ${t('commands/report:notesHidden', { count: hidden })}`);

	return {
		components: [
			{
				type: ComponentType.Container,
				components: [
					{ type: ComponentType.TextDisplay, content: title },
					{ type: ComponentType.TextDisplay, content: lines.join('\n\n') }
				]
			}
		],
		flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
		allowed_mentions: { parse: [] }
	};
}

/**
 * How much of a message the notes of a report take, below the 4000 characters of the texts of a message.
 */
const ReportNotesMaximumLength = 3800;

/**
 * What a moderator who clicks `Claim` on a report another moderator claimed is asked: who holds it since when, and a
 * button that takes it over. The button carries who held the claim, so it does not take it from somebody who claimed it
 * after the prompt was shown.
 *
 * @param t - The function to translate with, in the language of the moderator.
 * @param report - The report, which is claimed.
 * @param timeFormat - The `time-format` of the guild.
 */
export function renderReportTakeOverPrompt(
	t: Translator,
	report: Pick<Report, 'id' | 'claimedBy' | 'claimedAt' | 'createdAt'>,
	timeFormat?: string
): Pick<RESTPostAPIChannelMessageJSONBody, 'components' | 'flags' | 'allowed_mentions'> {
	const time = formatGuildTimestamp(Math.floor((report.claimedAt ?? report.createdAt) / 1000), timeFormat);
	return {
		components: [
			{
				type: ComponentType.Container,
				accent_color: WarningAccentColor,
				components: [
					{
						type: ComponentType.TextDisplay,
						content: t('commands/report:claimHeld', { moderator: userMention(report.claimedBy!), time })
					},
					{
						type: ComponentType.ActionRow,
						components: [
							{
								type: ComponentType.Button,
								style: ButtonStyle.Primary,
								custom_id: encodeReportId({ verb: 'takeOver', id: report.id, messageId: report.claimedBy, submit: false }),
								label: cutText(t('commands/report:buttonTakeOver'), 80),
								emoji: getEmojiComponent('Lock')
							}
						]
					}
				]
			}
		],
		flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
		allowed_mentions: { parse: [] }
	};
}

function isReportFooter(component: APIComponentInContainer): component is APISectionComponent {
	return component.type === ComponentType.Section && component.id === ReportFooterComponentId;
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
