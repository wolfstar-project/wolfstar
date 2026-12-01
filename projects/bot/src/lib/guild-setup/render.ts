import { getLanguageName } from '#lib/structures/settings-menu/values';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { Colors } from '#utils/constants';
import { channelMention, roleMention } from '@discordjs/formatters';
import {
	getSetupChannelFields,
	SetupModules,
	SetupRecommendedModules,
	SetupSteps,
	type SetupDraft,
	type SetupModule,
	type SetupStep
} from '#lib/guild-setup/draft';
import { encodeGuildSetupId, type GuildSetupVerb } from '#lib/guild-setup/ids';
import {
	ButtonStyle,
	ChannelType,
	ComponentType,
	MessageFlags,
	SelectMenuDefaultValueType,
	SeparatorSpacingSize,
	type APIActionRowComponent,
	type APIComponentInMessageActionRow,
	type APIInteractionResponseCallbackData,
	type APIComponentInContainer,
	type APIMessageTopLevelComponent,
	type APITextDisplayComponent,
	type RESTPostAPIChannelMessageJSONBody,
	type Snowflake
} from 'discord-api-types/v10';

const Root = 'commands/setup';

const StepNames = {
	modules: `${Root}:stepModules`,
	channels: `${Root}:stepChannels`,
	roles: `${Root}:stepRoles`,
	language: `${Root}:stepLanguage`,
	review: `${Root}:stepReview`
} as const satisfies Record<SetupStep, TranslationKey>;

const ModuleLabels = {
	modulesAutomod: `${Root}:moduleAutomod`,
	modulesModeration: `${Root}:moduleModeration`,
	modulesRoles: `${Root}:moduleRoles`,
	modulesLogs: `${Root}:moduleLogs`
} as const satisfies Record<SetupModule, TranslationKey>;

const ModuleDescriptions = {
	modulesAutomod: `${Root}:moduleAutomodDescription`,
	modulesModeration: `${Root}:moduleModerationDescription`,
	modulesRoles: `${Root}:moduleRolesDescription`,
	modulesLogs: `${Root}:moduleLogsDescription`
} as const satisfies Record<SetupModule, TranslationKey>;

/**
 * The most roles the select menus of the administrator and moderator roles take.
 */
const MaximumPickedRoles = 10;

/**
 * The most options a select menu has.
 */
const MaximumSelectOptions = 25;

const TextChannelTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

/**
 * What the setup shows next to the draft.
 */
export interface SetupContext {
	readonly t: Translator;
	/** The administrator who opened the setup, which every ID carries. */
	readonly ownerId: Snowflake;
	readonly guildName: string;
	readonly draft: SetupDraft;
	/** The languages the bot is translated to. */
	readonly languages: readonly string[];
	/** A line above the step, such as why a choice was refused. */
	readonly notice?: string | null;
}

function id(ownerId: Snowflake, verb: GuildSetupVerb, extra = '') {
	return encodeGuildSetupId({ sessionId: ownerId, verb, extra });
}

function text(content: string): APITextDisplayComponent {
	return { type: ComponentType.TextDisplay, content };
}

function row(...components: APIComponentInMessageActionRow[]): APIActionRowComponent<APIComponentInMessageActionRow> {
	return { type: ComponentType.ActionRow, components };
}

function mentions<Value extends string>(values: readonly Value[], format: (value: Value) => string, none: string) {
	return values.length === 0 ? none : values.map(format).join(', ');
}

/**
 * The message the bot posts in a channel of the server when it joins: what it does, and a button that opens the setup.
 *
 * @param t - The function to translate with, in the language of the server.
 * @param guildId - The server, which the button carries.
 */
export function renderSetupAnnouncement(t: Translator, guildId: Snowflake): RESTPostAPIChannelMessageJSONBody {
	return {
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] },
		components: [
			{
				type: ComponentType.Container,
				accent_color: Colors.Green,
				components: [
					text(t(`${Root}:announcement`)),
					{
						type: ComponentType.ActionRow,
						components: [
							{
								type: ComponentType.Button,
								style: ButtonStyle.Primary,
								label: t(`${Root}:announcementButton`),
								custom_id: encodeGuildSetupId({ sessionId: guildId, verb: 'start', extra: '' })
							}
						]
					}
				]
			}
		]
	};
}

function renderModules(context: SetupContext): APIComponentInContainer[] {
	const { t, ownerId, draft, guildName } = context;
	return [
		text(`### ${t(`${Root}:modulesTitle`, { name: guildName })}\n${t(`${Root}:modulesDescription`)}`),
		...SetupModules.map<APIComponentInContainer>((key) => {
			const on = draft.modules[key];
			const recommended = SetupRecommendedModules.includes(key) ? ` · ${t(`${Root}:recommended`)}` : '';
			return {
				type: ComponentType.Section,
				components: [text(`**${t(ModuleLabels[key])}**${recommended}\n-# ${t(ModuleDescriptions[key])}`)],
				accessory: {
					type: ComponentType.Button,
					style: on ? ButtonStyle.Success : ButtonStyle.Secondary,
					label: t(on ? `${Root}:moduleOn` : `${Root}:moduleOff`),
					custom_id: id(ownerId, 'toggle', key)
				}
			};
		})
	];
}

function renderChannelPicker(
	context: SetupContext,
	field: 'moderation' | 'automod' | 'events',
	value: Snowflake | null,
	description: TranslationKey
): APIComponentInContainer[] {
	const { t, ownerId } = context;
	return [
		text(t(description)),
		row({
			type: ComponentType.ChannelSelect,
			custom_id: id(ownerId, 'channel', field),
			placeholder: t(`${Root}:pickChannel`),
			channel_types: TextChannelTypes,
			min_values: 0,
			max_values: 1,
			...(value === null ? {} : { default_values: [{ id: value, type: SelectMenuDefaultValueType.Channel }] })
		})
	];
}

function renderChannels(context: SetupContext): APIComponentInContainer[] {
	const { t, draft } = context;
	const fields = getSetupChannelFields(draft);
	const pickers = [
		...(fields.moderation ? renderChannelPicker(context, 'moderation', draft.moderationChannel, `${Root}:channelModeration`) : []),
		...(fields.automod ? renderChannelPicker(context, 'automod', draft.automodChannel, `${Root}:channelAutomod`) : []),
		...(fields.events ? renderChannelPicker(context, 'events', draft.eventsChannel, `${Root}:channelEvents`) : [])
	];

	return [
		text(`### ${t(`${Root}:channelsTitle`)}\n${t(`${Root}:channelsDescription`)}`),
		...(pickers.length === 0 ? [text(t(`${Root}:channelsNone`))] : pickers)
	];
}

function renderRolePicker(
	context: SetupContext,
	field: 'admin' | 'moderator' | 'muted',
	values: readonly Snowflake[],
	description: TranslationKey,
	placeholder: TranslationKey
): APIComponentInContainer[] {
	const { t, ownerId } = context;
	return [
		text(t(description)),
		row({
			type: ComponentType.RoleSelect,
			custom_id: id(ownerId, 'roles', field),
			placeholder: t(placeholder),
			min_values: 0,
			max_values: field === 'muted' ? 1 : MaximumPickedRoles,
			...(values.length === 0 ? {} : { default_values: values.map((value) => ({ id: value, type: SelectMenuDefaultValueType.Role })) })
		})
	];
}

function renderRoles(context: SetupContext): APIComponentInContainer[] {
	const { t, draft } = context;
	return [
		text(`### ${t(`${Root}:rolesTitle`)}\n${t(`${Root}:rolesDescription`)}`),
		...renderRolePicker(context, 'admin', draft.admin, `${Root}:rolesAdmin`, `${Root}:pickAdminRoles`),
		...renderRolePicker(context, 'moderator', draft.moderator, `${Root}:rolesModerator`, `${Root}:pickModeratorRoles`),
		...renderRolePicker(context, 'muted', draft.muted === null ? [] : [draft.muted], `${Root}:rolesMuted`, `${Root}:pickMutedRole`)
	];
}

/**
 * The languages a select menu shows: the one the server has first, then the rest, at most as many as a menu holds.
 */
export function getLanguageOptions(languages: readonly string[], current: string): string[] {
	const others = languages.filter((language) => language !== current);
	return [current, ...others].slice(0, MaximumSelectOptions);
}

function renderLanguage(context: SetupContext): APIComponentInContainer[] {
	const { t, ownerId, draft, languages } = context;
	return [
		text(`### ${t(`${Root}:languageTitle`)}\n${t(`${Root}:languageDescription`)}`),
		row({
			type: ComponentType.StringSelect,
			custom_id: id(ownerId, 'language'),
			placeholder: t(`${Root}:pickLanguage`),
			options: getLanguageOptions(languages, draft.language).map((language) => ({
				label: getLanguageName(language),
				description: language,
				value: language,
				default: language === draft.language
			}))
		})
	];
}

/**
 * Describes what a finished setup will write, a line each, as the review shows it.
 */
function describeSetupDraft(t: Translator, draft: SetupDraft): string[] {
	const notSet = t(`${Root}:unchanged`);
	const channel = (value: Snowflake | null) => (value === null ? notSet : channelMention(value));
	const fields = getSetupChannelFields(draft);
	const on = SetupModules.filter((key) => draft.modules[key]).map((key) => t(ModuleLabels[key]));

	return [
		t(`${Root}:reviewModules`, { value: on.length === 0 ? t(`${Root}:reviewModulesNone`) : on.join(', ') }),
		...(fields.moderation ? [t(`${Root}:reviewModerationLog`, { value: channel(draft.moderationChannel) })] : []),
		...(fields.automod ? [t(`${Root}:reviewAutomodLog`, { value: channel(draft.automodChannel) })] : []),
		...(fields.events ? [t(`${Root}:reviewEventLog`, { value: channel(draft.eventsChannel) })] : []),
		t(`${Root}:reviewAdmin`, { value: mentions(draft.admin, roleMention, notSet) }),
		t(`${Root}:reviewModerator`, { value: mentions(draft.moderator, roleMention, notSet) }),
		t(`${Root}:reviewMuted`, { value: draft.muted === null ? notSet : roleMention(draft.muted) }),
		t(`${Root}:reviewLanguage`, { value: `${getLanguageName(draft.language)} (\`${draft.language}\`)` })
	];
}

function renderReview(context: SetupContext): APIComponentInContainer[] {
	const { t, ownerId, draft, guildName } = context;
	return [
		text(`### ${t(`${Root}:reviewTitle`)}\n${t(`${Root}:reviewDescription`, { name: guildName })}`),
		text(describeSetupDraft(t, draft).join('\n')),
		row(
			...SetupSteps.slice(0, -1).map<APIComponentInMessageActionRow>((step, index) => ({
				type: ComponentType.Button,
				style: ButtonStyle.Secondary,
				label: `${t(`${Root}:edit`)} · ${t(StepNames[step])}`,
				custom_id: id(ownerId, 'goto', String(index + 1))
			}))
		)
	];
}

const StepRenderers = {
	modules: renderModules,
	channels: renderChannels,
	roles: renderRoles,
	language: renderLanguage,
	review: renderReview
} as const satisfies Record<SetupStep, (context: SetupContext) => APIComponentInContainer[]>;

/**
 * Renders the step the draft is on: a container with its heading, its controls and, under it, the buttons that move
 * between steps. The message is private to the administrator.
 */
export function renderSetupStep(context: SetupContext): APIInteractionResponseCallbackData {
	const { t, ownerId, draft, notice } = context;
	const step = SetupSteps[draft.step - 1] ?? SetupSteps[0];
	const last = draft.step >= SetupSteps.length;

	const header = `## ${t(`${Root}:title`, { name: context.guildName })}\n-# ${t(`${Root}:stepOf`, { step: draft.step, total: SetupSteps.length, name: t(StepNames[step]) })}`;
	const components: APIMessageTopLevelComponent[] = [
		{
			type: ComponentType.Container,
			accent_color: Colors.Green,
			components: [
				...(notice ? [text(`⚠️ ${notice}`)] : []),
				text(header),
				{ type: ComponentType.Separator, divider: true, spacing: SeparatorSpacingSize.Small },
				...StepRenderers[step](context)
			]
		},
		row(
			{
				type: ComponentType.Button,
				style: ButtonStyle.Secondary,
				label: t(`${Root}:back`),
				custom_id: id(ownerId, 'back'),
				disabled: draft.step <= 1
			},
			last
				? { type: ComponentType.Button, style: ButtonStyle.Success, label: t(`${Root}:finish`), custom_id: id(ownerId, 'finish') }
				: { type: ComponentType.Button, style: ButtonStyle.Primary, label: t(`${Root}:next`), custom_id: id(ownerId, 'next') },
			{ type: ComponentType.Button, style: ButtonStyle.Secondary, label: t(`${Root}:cancel`), custom_id: id(ownerId, 'cancel') }
		)
	];

	return { components, flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2, allowed_mentions: { parse: [] } };
}

/**
 * What takes the place of the setup once it is finished or left: one line, no controls.
 */
export function renderSetupOutcome(content: string, color: Colors.Green | Colors.Grey): APIInteractionResponseCallbackData {
	return {
		components: [{ type: ComponentType.Container, accent_color: color, components: [text(content)] }],
		flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] }
	};
}
