import { encodeVerificationPanelId, formatVerificationToggleTarget } from '#lib/verification/ids';
import type { VerificationPanelAction, VerificationPanelVerb } from '#lib/verification/ids';
import { getVerificationModuleBlockers, getVerificationStageBlockers } from '#lib/verification/readiness';
import type { VerificationReadinessContext, VerificationStageBlocker } from '#lib/verification/readiness';
import { formatVerificationRule, formatVerificationSeconds, getVerificationDashboardUrl, VerificationPanelRoot } from '#lib/verification/rules';
import type { GuildVerificationConfig } from '#lib/verification/store';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { encodeSettingsMenuId } from '#lib/structures/settings-menu/ids';
import { Colors } from '#utils/constants';
import { getEmojiComponent } from '#utils/emojis';
import { channelMention, roleMention } from '@discordjs/formatters';
import { cutText } from '@sapphire/utilities';
import {
	ButtonStyle,
	ChannelType,
	ComponentType,
	MessageFlags,
	SelectMenuDefaultValueType,
	SeparatorSpacingSize,
	TextInputStyle
} from 'discord-api-types/v10';
import type {
	APIActionRowComponent,
	APIComponentInMessageActionRow,
	APIInteractionResponseCallbackData,
	APIMessageTopLevelComponent,
	APIModalInteractionResponseCallbackData,
	APITextDisplayComponent,
	Snowflake
} from 'discord-api-types/v10';
import {
	MaximumVerificationAnswerLength,
	MaximumVerificationAnswers,
	MaximumVerificationQuestionLength,
	MaximumVerificationStageNameLength,
	MaximumVerificationStages,
	VerificationAttemptLimits,
	VerificationFailureTimeoutLimits,
	VerificationStageAudiences,
	VerificationTimeLimitLimits,
	normalizeVerificationStageInput
} from 'wolfstar-database';
import type {
	VerificationChallenge,
	VerificationCounts,
	VerificationStage,
	VerificationStageInput,
	VerificationStageProblem
} from 'wolfstar-database';

const Root = VerificationPanelRoot;

/**
 * The custom IDs of the inputs of the modal of a stage.
 */
export const VerificationStageInputs = {
	name: 'name',
	question: 'question',
	answers: 'answers',
	attempts: 'attempts',
	timeLimit: 'time-limit'
} as const;

/**
 * The failure timeouts the panel offers, in seconds: ten minutes, an hour, a day and a week.
 */
export const VerificationFailureTimeoutChoices = [600, 3600, 86_400, 604_800] as const;

/**
 * What the panel shows, and who it is for.
 */
export interface VerificationPanelContext {
	readonly t: Translator;
	readonly guildId: Snowflake;
	readonly ownerId: Snowflake;
	readonly config: GuildVerificationConfig;
	readonly readiness: VerificationReadinessContext;
	readonly counts: VerificationCounts;
	/** A line above the page, such as what was saved or why it was refused. */
	readonly notice?: string | null;
}

/**
 * What the custom IDs of the panel carry: who opened it, and the revision it showed.
 */
type VerificationPanelIdContext = Pick<VerificationPanelContext, 'ownerId'> & { readonly config: Pick<GuildVerificationConfig, 'message'> };

function id(context: VerificationPanelIdContext, verb: VerificationPanelVerb, stageId = '', extra = '') {
	const action: VerificationPanelAction = { ownerId: context.ownerId, verb, revision: context.config.message.revision, stageId, extra };
	return encodeVerificationPanelId(action);
}

function text(content: string): APITextDisplayComponent {
	return { type: ComponentType.TextDisplay, content };
}

function row(...components: Array<APIComponentInMessageActionRow>): APIActionRowComponent<APIComponentInMessageActionRow> {
	return { type: ComponentType.ActionRow, components };
}

/**
 * Describes what keeps a stage from working, a line each.
 */
export function describeVerificationBlockers(t: Translator, blockers: ReadonlyArray<VerificationStageBlocker>): string {
	if (blockers.length === 0) {
		return t(`${Root}:ready`);
	}
	return blockers.map((blocker) => `⚠️ ${t(`${Root}:blocker${blocker}`)}`).join('\n');
}

/**
 * Describes why a stage was refused, a line each.
 */
export function describeVerificationProblems(t: Translator, problems: ReadonlyArray<VerificationStageProblem>): string {
	const limits = {
		maximumName: MaximumVerificationStageNameLength,
		maximumStages: MaximumVerificationStages,
		maximumQuestion: MaximumVerificationQuestionLength,
		maximumAnswers: MaximumVerificationAnswers,
		maximumAnswer: MaximumVerificationAnswerLength,
		minimumAttempts: VerificationAttemptLimits.minimum,
		maximumAttempts: VerificationAttemptLimits.maximum,
		minimumTimeLimit: VerificationTimeLimitLimits.minimum / 60,
		maximumTimeLimit: VerificationTimeLimitLimits.maximum / 60,
		minimumTimeout: formatVerificationSeconds(VerificationFailureTimeoutLimits.minimum),
		maximumTimeout: formatVerificationSeconds(VerificationFailureTimeoutLimits.maximum)
	};
	return problems.map((problem) => `⚠️ ${t(`${Root}:problem${problem}`, limits)}`).join('\n');
}

function describeFailure(t: Translator, stage: VerificationStage): string {
	if (stage.failureAction === 'Timeout') {
		return t(`${Root}:failureTimeoutFor`, { duration: formatVerificationSeconds(stage.failureTimeout ?? 0) });
	}
	return t(`${Root}:failure${stage.failureAction}`);
}

function describeStageLine(t: Translator, stage: VerificationStage, index: number, readiness: VerificationReadinessContext): string {
	const details = [
		t(`${Root}:audience${stage.audience}`),
		t(`${Root}:trigger${stage.trigger}`),
		t(`${Root}:challenge${stage.challenge}`),
		describeFailure(t, stage)
	].join(' · ');
	const status = stage.enabled ? '' : ` ${t(`${Root}:stageDisabled`)}`;
	const blockers = describeVerificationBlockers(t, getVerificationStageBlockers(stage, readiness));
	return cutText(`**${index + 1}. ${stage.name}**${status}\n-# ${details}\n${blockers}`, MaximumStageLength);
}

/**
 * Discord counts 4000 characters across the texts of a message: the summary and the stages are cut to these, and the
 * rules get what is left.
 */
const MaximumPanelLength = 3900;
const MaximumSummaryLength = 900;
const MaximumStageLength = 400;
const MaximumNoticeLength = 400;

/**
 * Lists the rules, to read only, as many as fit in `maximum` characters: the dashboard, which edits them, has them all.
 */
function describeRules({ t, guildId, config }: Pick<VerificationPanelContext, 't' | 'guildId' | 'config'>, maximum: number): string {
	const title = `### ${t(`${Root}:rulesTitle`)}`;
	const edit = t(`${Root}:rulesEdit`, { url: getVerificationDashboardUrl(guildId) });
	if (config.rules.length === 0) {
		return `${title}\n${t(`${Root}:rulesNone`)} ${edit}`;
	}

	const lines = config.rules.map((rule) => formatVerificationRule(t, rule));
	for (let shown = lines.length; shown > 0; shown--) {
		const hidden = lines.length - shown;
		const more = hidden === 0 ? [] : [t(`${Root}:rulesMore`, { count: hidden })];
		const content = [title, ...lines.slice(0, shown), ...more, edit].join('\n');
		if (content.length <= maximum) {
			return content;
		}
	}
	return [title, t(`${Root}:rulesMore`, { count: lines.length }), edit].join('\n');
}

function withNotice(context: Pick<VerificationPanelContext, 'notice'>, components: Array<APIMessageTopLevelComponent>) {
	return context.notice ? [text(cutText(context.notice, MaximumNoticeLength)), ...components] : components;
}

/**
 * Renders the summary of the panel: the switch, the log channel, the verification message, this week's counts, every
 * stage with what keeps it from working, and the rules to read.
 */
export function renderVerificationPanel(context: VerificationPanelContext): APIInteractionResponseCallbackData {
	const { t, config, readiness, counts } = context;
	const { settings, stages } = config;
	const enabled = settings.verificationEnabled;
	const logChannelId = settings.verificationLogChannel;
	const none = t(`${Root}:none`);
	const summary = cutText(
		[
			`## ${t(`${Root}:title`)}`,
			t(`${Root}:status`, { status: t(enabled ? `${Root}:on` : `${Root}:off`) }),
			t(`${Root}:logChannel`, { channel: logChannelId === null ? none : channelMention(logChannelId) }),
			t(`${Root}:message`, {
				message:
					config.message.channelId !== null && readiness.message !== 'None'
						? channelMention(config.message.channelId)
						: t(`${Root}:messageNotPosted`)
			}),
			t(`${Root}:week`, { stopped: counts.stopped, passed: counts.verified, failed: counts.failed, waiting: counts.waiting }),
			t(`${Root}:stagesCount`, {
				count: stages.filter((stage) => stage.enabled).length,
				total: stages.length,
				maximum: MaximumVerificationStages
			}),
			...getVerificationModuleBlockers(config, readiness).map((blocker) => `⚠️ ${t(`${Root}:module${blocker}`)}`)
		].join('\n'),
		MaximumSummaryLength
	);

	const stageLines = stages.length === 0 ? [t(`${Root}:stagesNone`)] : stages.map((stage, index) => describeStageLine(t, stage, index, readiness));
	const rules = describeRules(
		context,
		MaximumPanelLength - (context.notice === null ? 0 : MaximumNoticeLength) - summary.length - stageLines.join('').length
	);
	const separator = { type: ComponentType.Separator as const, divider: true, spacing: SeparatorSpacingSize.Small };

	const components: Array<APIMessageTopLevelComponent> = [
		{
			type: ComponentType.Container,
			accent_color: enabled ? Colors.Green : Colors.Grey,
			components: [text(summary), separator, ...stageLines.map((line) => text(line)), separator, text(rules)]
		},
		row(
			// The page of the settings menu the panel is opened from:
			{
				type: ComponentType.Button,
				style: ButtonStyle.Secondary,
				label: t(`${Root}:settings`),
				emoji: getEmojiComponent('ModuleGeneral'),
				custom_id: encodeSettingsMenuId({ ownerId: context.ownerId, verb: 'view', target: 'verification', page: 0 })
			},
			{
				type: ComponentType.Button,
				style: enabled ? ButtonStyle.Danger : ButtonStyle.Success,
				label: t(enabled ? `${Root}:disable` : `${Root}:enable`),
				custom_id: id(context, 'toggle', '', formatVerificationToggleTarget(!enabled))
			},
			{
				type: ComponentType.Button,
				style: ButtonStyle.Primary,
				label: t(`${Root}:create`),
				custom_id: id(context, 'create'),
				disabled: stages.length >= MaximumVerificationStages
			},
			{
				type: ComponentType.Button,
				style: ButtonStyle.Secondary,
				label: t(`${Root}:logClear`),
				custom_id: id(context, 'logClear'),
				disabled: logChannelId === null
			},
			{ type: ComponentType.Button, style: ButtonStyle.Secondary, label: t(`${Root}:reload`), custom_id: id(context, 'home') }
		)
	];

	if (stages.length > 0) {
		components.push(
			row({
				type: ComponentType.StringSelect,
				custom_id: id(context, 'stage'),
				placeholder: t(`${Root}:pickStage`),
				options: stages.map((stage, index) => ({ label: cutText(`${index + 1}. ${stage.name}`, 100), value: stage.id }))
			})
		);
	}

	components.push(
		row({
			type: ComponentType.ChannelSelect,
			custom_id: id(context, 'log'),
			placeholder: t(`${Root}:pickLogChannel`),
			channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
			...(logChannelId === null ? null : { default_values: [{ id: logChannelId, type: SelectMenuDefaultValueType.Channel }] })
		}),
		row({
			type: ComponentType.ChannelSelect,
			custom_id: id(context, 'post'),
			placeholder: t(readiness.message !== 'None' ? `${Root}:pickMoveMessage` : `${Root}:pickPostMessage`),
			channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement]
		})
	);

	return {
		components: withNotice(context, components),
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] }
	};
}

/**
 * Renders the page of a stage: what it is set to, what keeps it from working, and its controls.
 *
 * @param confirmDelete - Whether `Delete` was pressed once, so the next press deletes.
 */
export function renderVerificationStagePage(
	context: VerificationPanelContext,
	stage: VerificationStage,
	confirmDelete = false
): APIInteractionResponseCallbackData {
	const { t, config, readiness } = context;
	const index = config.stages.findIndex((entry) => entry.id === stage.id);
	const none = t(`${Root}:none`);
	const lines = [
		`## ${index + 1}. ${stage.name}`,
		t(`${Root}:status`, { status: t(stage.enabled ? `${Root}:on` : `${Root}:off`) }),
		t(`${Root}:stageAudience`, { value: t(`${Root}:audience${stage.audience}`) }),
		t(`${Root}:stageTrigger`, { value: t(`${Root}:trigger${stage.trigger}`) }),
		t(`${Root}:stageChallenge`, { value: t(`${Root}:challenge${stage.challenge}`) }),
		...(stage.challenge === 'Question'
			? [t(`${Root}:stageQuestion`, { value: stage.question ?? none }), t(`${Root}:stageAnswers`, { count: stage.answers.length })]
			: []),
		t(`${Root}:stageAttempts`, { value: stage.maxAttempts }),
		t(`${Root}:stageTimeLimit`, { value: stage.timeLimit === 0 ? none : formatVerificationSeconds(stage.timeLimit) }),
		t(`${Root}:stageRole`, { value: stage.roleId === null ? none : roleMention(stage.roleId) }),
		t(`${Root}:stageFailure`, { value: describeFailure(t, stage) }),
		'',
		describeVerificationBlockers(t, getVerificationStageBlockers(stage, readiness))
	];

	const components: Array<APIMessageTopLevelComponent> = [
		{ type: ComponentType.Container, accent_color: stage.enabled ? Colors.Blue : Colors.Grey, components: [text(lines.join('\n'))] },
		row({
			type: ComponentType.StringSelect,
			custom_id: id(context, 'audience', stage.id),
			options: VerificationStageAudiences.map((audience) => ({
				label: t(`${Root}:audience${audience}`),
				value: audience,
				default: stage.audience === audience
			}))
		}),
		row({
			type: ComponentType.StringSelect,
			custom_id: id(context, 'trigger', stage.id),
			options: (['Join', 'NativeOnboarding'] as const).map((trigger) => ({
				label: t(`${Root}:trigger${trigger}`),
				value: trigger,
				default: stage.trigger === trigger
			}))
		}),
		row({
			type: ComponentType.StringSelect,
			custom_id: id(context, 'challenge', stage.id),
			options: getChallengeChoices(stage, config.stages, readiness.captchaAvailable).map((challenge) => ({
				label: t(`${Root}:challenge${challenge}`),
				value: challenge,
				default: stage.challenge === challenge
			}))
		}),
		row({
			type: ComponentType.StringSelect,
			custom_id: id(context, 'failure', stage.id),
			options: getFailureChoices(stage).map((choice) => ({
				label:
					choice.action === 'Timeout'
						? t(`${Root}:failureTimeoutFor`, { duration: formatVerificationSeconds(choice.seconds) })
						: t(`${Root}:failure${choice.action}`),
				value: choice.value,
				default: choice.current
			}))
		}),
		row({
			type: ComponentType.RoleSelect,
			custom_id: id(context, 'role', stage.id),
			placeholder: t(`${Root}:pickRole`),
			...(stage.roleId === null ? null : { default_values: [{ id: stage.roleId, type: SelectMenuDefaultValueType.Role }] })
		}),
		row(
			{ type: ComponentType.Button, style: ButtonStyle.Primary, label: t(`${Root}:edit`), custom_id: id(context, 'edit', stage.id) },
			{
				type: ComponentType.Button,
				style: ButtonStyle.Secondary,
				label: t(`${Root}:up`),
				custom_id: id(context, 'up', stage.id),
				disabled: index <= 0
			},
			{
				type: ComponentType.Button,
				style: ButtonStyle.Secondary,
				label: t(`${Root}:down`),
				custom_id: id(context, 'down', stage.id),
				disabled: index === config.stages.length - 1
			},
			{
				type: ComponentType.Button,
				style: stage.enabled ? ButtonStyle.Secondary : ButtonStyle.Success,
				label: t(stage.enabled ? `${Root}:stageSwitchOff` : `${Root}:stageSwitchOn`),
				custom_id: id(context, 'switch', stage.id)
			},
			{
				type: ComponentType.Button,
				style: ButtonStyle.Danger,
				label: t(confirmDelete ? `${Root}:deleteConfirm` : `${Root}:delete`),
				custom_id: id(context, 'delete', stage.id, confirmDelete ? 'confirm' : '')
			}
		),
		row(
			{ type: ComponentType.Button, style: ButtonStyle.Secondary, label: t(`${Root}:back`), custom_id: id(context, 'home') },
			{
				type: ComponentType.Button,
				style: ButtonStyle.Secondary,
				label: t(`${Root}:roleClear`),
				custom_id: id(context, 'roleClear', stage.id),
				disabled: stage.roleId === null
			}
		)
	];

	return {
		components: withNotice(context, components),
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] }
	};
}

/**
 * The challenges the panel offers a stage: the captcha only once the website serves it, the trust check only while no
 * other stage has it, or to the stage that has them.
 */
export function getChallengeChoices(
	stage: Pick<VerificationStage, 'id' | 'challenge'>,
	stages: ReadonlyArray<Pick<VerificationStage, 'id' | 'challenge'>>,
	captchaAvailable: boolean
): Array<VerificationChallenge> {
	const choices: Array<VerificationChallenge> = ['Button', 'Emoji', 'Question'];
	if (captchaAvailable || stage.challenge === 'Captcha') {
		choices.push('Captcha');
	}
	if (!stages.some((other) => other.id !== stage.id && other.challenge === 'Trust')) {
		choices.push('Trust');
	}
	return choices;
}

/**
 * The failure actions the panel offers: nothing, a kick, or a timeout of one of {@linkcode VerificationFailureTimeoutChoices},
 * and the timeout the stage has when the dashboard set another one. A `Trust` stage takes no timeout: the member would
 * wait for the page again with nothing changed. A value is `None`, `Kick` or `Timeout:<seconds>`.
 */
export function getFailureChoices(stage: Pick<VerificationStage, 'challenge' | 'failureAction' | 'failureTimeout'>) {
	const timeouts: Array<number> = stage.challenge === 'Trust' ? [] : [...VerificationFailureTimeoutChoices];
	if (stage.failureAction === 'Timeout' && stage.failureTimeout !== null && !timeouts.includes(stage.failureTimeout)) {
		timeouts.push(stage.failureTimeout);
		timeouts.sort((a, b) => a - b);
	}

	return [
		{ action: 'None' as const, seconds: 0, value: 'None', current: stage.failureAction === 'None' },
		{ action: 'Kick' as const, seconds: 0, value: 'Kick', current: stage.failureAction === 'Kick' },
		...timeouts.map((seconds) => ({
			action: 'Timeout' as const,
			seconds,
			value: `Timeout:${seconds}`,
			current: stage.failureAction === 'Timeout' && stage.failureTimeout === seconds
		}))
	];
}

/**
 * Reads the value of the failure select menu, see {@linkcode getFailureChoices}.
 */
export function parseFailureChoice(value: string): { action: 'None' | 'Kick' | 'Timeout'; timeout: number | null } | null {
	if (value === 'None' || value === 'Kick') {
		return { action: value, timeout: null };
	}

	const [action, seconds] = value.split(':');
	const timeout = Number(seconds);
	return action === 'Timeout' && Number.isSafeInteger(timeout) ? { action, timeout } : null;
}

/**
 * Renders the page told when the verification changed since the panel was opened: nothing was saved.
 */
export function renderVerificationConflict(t: Translator, ownerId: Snowflake): APIInteractionResponseCallbackData {
	// `home` reads the verification anew, whatever revision it carries:
	const reload = encodeVerificationPanelId({ ownerId, verb: 'home', revision: 0, stageId: '', extra: '' });
	return {
		components: [
			{
				type: ComponentType.Container,
				accent_color: Colors.Amber,
				components: [text(`## ${t(`${Root}:conflictTitle`)}\n${t(`${Root}:conflictDescription`)}`)]
			},
			row({ type: ComponentType.Button, style: ButtonStyle.Primary, label: t(`${Root}:reload`), custom_id: reload })
		],
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] }
	};
}

/**
 * The values the modal of a stage starts with.
 */
export interface VerificationStageModalValues {
	readonly name: string;
	readonly question: string | null;
	readonly answers: ReadonlyArray<string>;
	readonly maxAttempts: number;
	readonly timeLimit: number;
}

/**
 * Renders the modal of the texts of a stage: its name, its attempts and its time limit, and its question and answers
 * when the stage is, or becomes, a `Question` one.
 *
 * @param verb - `createSubmit` for a new stage, `editSubmit` for one that exists.
 * @param challenge - The challenge the stage has once submitted.
 */
export function renderVerificationStageModal(
	context: VerificationPanelIdContext & Pick<VerificationPanelContext, 't'>,
	verb: 'createSubmit' | 'editSubmit',
	stageId: string,
	challenge: VerificationChallenge | 'Any',
	values: VerificationStageModalValues
): APIModalInteractionResponseCallbackData {
	const { t } = context;
	const input = (
		inputId: string,
		label: TranslationKey,
		description: TranslationKey,
		options: { style: TextInputStyle; required: boolean; maxLength: number; value: string },
		descriptionOptions: Record<string, number> = {}
	) => ({
		type: ComponentType.Label as const,
		label: cutText(t(label), 45),
		description: cutText(t(description, descriptionOptions), 100),
		component: {
			type: ComponentType.TextInput as const,
			custom_id: inputId,
			style: options.style,
			required: options.required,
			max_length: options.maxLength,
			...(options.value === '' ? null : { value: options.value })
		}
	});

	const asksQuestion = challenge === 'Question' || challenge === 'Any';
	const required = challenge === 'Question';
	return {
		custom_id: id(context, verb, stageId, challenge === 'Any' ? '' : challenge),
		title: cutText(t(verb === 'createSubmit' ? `${Root}:modalCreateTitle` : `${Root}:modalEditTitle`), 45),
		components: [
			input(VerificationStageInputs.name, `${Root}:modalName`, `${Root}:modalNameDescription`, {
				style: TextInputStyle.Short,
				required: true,
				maxLength: MaximumVerificationStageNameLength,
				value: values.name
			}),
			...(asksQuestion
				? [
						input(VerificationStageInputs.question, `${Root}:modalQuestion`, `${Root}:modalQuestionDescription`, {
							style: TextInputStyle.Paragraph,
							required,
							maxLength: MaximumVerificationQuestionLength,
							value: values.question ?? ''
						}),
						input(
							VerificationStageInputs.answers,
							`${Root}:modalAnswers`,
							`${Root}:modalAnswersDescription`,
							{
								style: TextInputStyle.Paragraph,
								required,
								maxLength: (MaximumVerificationAnswerLength + 1) * MaximumVerificationAnswers,
								value: values.answers.join('\n')
							},
							{ maximum: MaximumVerificationAnswers }
						)
					]
				: []),
			input(
				VerificationStageInputs.attempts,
				`${Root}:modalAttempts`,
				`${Root}:modalAttemptsDescription`,
				{ style: TextInputStyle.Short, required: true, maxLength: 1, value: String(values.maxAttempts) },
				{ minimum: VerificationAttemptLimits.minimum, maximum: VerificationAttemptLimits.maximum }
			),
			input(
				VerificationStageInputs.timeLimit,
				`${Root}:modalTimeLimit`,
				`${Root}:modalTimeLimitDescription`,
				{
					style: TextInputStyle.Short,
					required: true,
					maxLength: VerificationTimeLimitInputLength,
					value: formatVerificationTimeLimitMinutes(values.timeLimit)
				},
				{ minimum: VerificationTimeLimitLimits.minimum / 60, maximum: VerificationTimeLimitLimits.maximum / 60 }
			)
		]
	};
}

/**
 * The longest text of the time limit in the modal: `10079.98`, the longest number of minutes
 * {@linkcode formatVerificationTimeLimitMinutes} writes for a time limit the dashboard can save.
 */
export const VerificationTimeLimitInputLength = 8;

/**
 * Writes a time limit in seconds as the minutes the modal shows, with two decimals at most: `61` is `1.02`.
 *
 * @remarks The dashboard saves any whole number of seconds. Two decimals of a minute are off by 0.3 seconds at most,
 * so {@linkcode parseVerificationTimeLimitMinutes} reads every saved value back as it was.
 */
export function formatVerificationTimeLimitMinutes(seconds: number): string {
	return String(Math.round((seconds / 60) * 100) / 100);
}

/**
 * Reads the minutes typed in the modal as whole seconds. A comma is read as a decimal point.
 *
 * @returns The seconds, `NaN` when the text is no number, which the validation refuses as a time limit out of range.
 */
export function parseVerificationTimeLimitMinutes(text: string): number {
	const trimmed = text.trim().replace(',', '.');
	const minutes = trimmed.length === 0 ? Number.NaN : Number(trimmed);
	return Number.isFinite(minutes) ? Math.round(minutes * 60) : Number.NaN;
}

/**
 * What the modal of a new stage gives.
 */
export type VerificationStageModalInput = Pick<VerificationStageInput, 'name' | 'question' | 'answers' | 'maxAttempts' | 'timeLimit'>;

/**
 * The stage the modal of a new stage creates, normalized: a `Question` stage when a question or an answer is left
 * after trimming, a `Button` stage otherwise.
 *
 * @remarks The choice is made on the normalized text. An answers field left empty reads as one empty answer, which
 * would make a question stage with nothing to ask.
 */
export function createVerificationStageInput(values: VerificationStageModalInput): VerificationStageInput {
	const input = normalizeVerificationStageInput({ ...VerificationDefaultStage, ...values });
	return { ...input, challenge: input.question === null && input.answers.length === 0 ? 'Button' : 'Question' };
}

/**
 * What a new stage is set to, but for what its modal gives.
 */
const VerificationDefaultStage: VerificationStageInput = {
	name: '',
	enabled: true,
	audience: 'Everyone',
	trigger: 'Join',
	challenge: 'Button',
	question: null,
	answers: [],
	maxAttempts: 3,
	timeLimit: 600,
	roleId: null,
	failureAction: 'None',
	failureTimeout: null
};
