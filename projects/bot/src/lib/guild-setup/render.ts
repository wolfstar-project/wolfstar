import { getLanguageName, MaximumSelectValues } from '#lib/structures/settings-menu/values';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { Colors } from '#utils/constants';
import { Emojis, getEmojiComponent } from '#utils/emojis';
import { channelMention, roleMention } from '@discordjs/formatters';
import { getSetupChannelFields, SetupModules, SetupSteps, type SetupDraft, type SetupModule, type SetupStep } from '#lib/guild-setup/draft';
import { encodeGuildSetupId, type GuildSetupVerb } from '#lib/guild-setup/ids';
import {
	ButtonStyle,
	ChannelType,
	ComponentType,
	MessageFlags,
	SelectMenuDefaultValueType,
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
const AccentColor = 0x5865f2;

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
	const { t, ownerId, draft } = context;
	return SetupModules.map<APIComponentInContainer>((key) => ({
		type: ComponentType.Section,
		components: [text(`**${t(ModuleLabels[key])}**\n-# ${t(ModuleDescriptions[key])}`)],
		accessory: {
			type: ComponentType.Button,
			style: ButtonStyle.Secondary,
			emoji: getEmojiComponent(draft.modules[key] ? 'Checked' : 'Unchecked'),
			custom_id: id(ownerId, 'toggle', key)
		}
	}));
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

	return [text(t(`${Root}:channelsDescription`)), ...(pickers.length === 0 ? [text(t(`${Root}:channelsNone`))] : pickers)];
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
			max_values: field === 'muted' ? 1 : MaximumSelectValues,
			...(values.length === 0 ? {} : { default_values: values.map((value) => ({ id: value, type: SelectMenuDefaultValueType.Role })) })
		})
	];
}

function renderRoles(context: SetupContext): APIComponentInContainer[] {
	const { t, draft } = context;
	return [
		text(t(`${Root}:rolesDescription`)),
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
		text(t(`${Root}:languageDescription`)),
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
function describeSetupDraft(t: Translator, draft: SetupDraft): Record<Exclude<SetupStep, 'review'>, string[]> {
	const notSet = t(`${Root}:unchanged`);
	const channel = (value: Snowflake | null) => (value === null ? notSet : channelMention(value));
	const fields = getSetupChannelFields(draft);
	const on = SetupModules.filter((key) => draft.modules[key]).map((key) => t(ModuleLabels[key]));

	return {
		modules: [t(`${Root}:reviewModules`, { value: on.length === 0 ? t(`${Root}:reviewModulesNone`) : on.join(', ') })],
		channels: [
			...(fields.moderation ? [t(`${Root}:reviewModerationLog`, { value: channel(draft.moderationChannel) })] : []),
			...(fields.automod ? [t(`${Root}:reviewAutomodLog`, { value: channel(draft.automodChannel) })] : []),
			...(fields.events ? [t(`${Root}:reviewEventLog`, { value: channel(draft.eventsChannel) })] : [])
		],
		roles: [
			t(`${Root}:reviewAdmin`, { value: mentions(draft.admin, roleMention, notSet) }),
			t(`${Root}:reviewModerator`, { value: mentions(draft.moderator, roleMention, notSet) }),
			t(`${Root}:reviewMuted`, { value: draft.muted === null ? notSet : roleMention(draft.muted) })
		],
		language: [t(`${Root}:reviewLanguage`, { value: `${getLanguageName(draft.language)} (\`${draft.language}\`)` })]
	};
}

function renderReview(context: SetupContext): APIComponentInContainer[] {
	const { t, ownerId, draft, guildName } = context;
	const summaries = describeSetupDraft(t, draft);
	return [
		text(`### ${t(`${Root}:reviewTitle`)}\n${t(`${Root}:reviewDescription`, { name: guildName })}`),
		...(['modules', 'channels', 'roles', 'language'] as const).map<APIComponentInContainer>((step, index) => ({
			type: ComponentType.Section,
			components: [text(summaries[step].length === 0 ? `**${t(StepNames[step])}**: ${t(`${Root}:unchanged`)}` : summaries[step].join('\n'))],
			accessory: {
				type: ComponentType.Button,
				style: ButtonStyle.Secondary,
				emoji: getEmojiComponent('Edit'),
				custom_id: id(ownerId, 'goto', String(index + 1))
			}
		}))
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
 * Renders the private setup panel with a section menu, setting rows and a review before saving.
 */
export function renderSetupStep(context: SetupContext): APIInteractionResponseCallbackData {
	const { t, ownerId, draft, notice } = context;
	const step = SetupSteps[draft.step - 1] ?? SetupSteps[0];
	const last = step === 'review';

	const header = `## ${t(`${Root}:title`, { name: context.guildName })}\n-# ${t(`${Root}:menuSubtitle`, { name: context.guildName })}`;
	const components: APIMessageTopLevelComponent[] = [
		{
			type: ComponentType.Container,
			accent_color: AccentColor,
			components: [
				...(notice ? [text(`${Emojis.Warning} ${notice}`)] : []),
				{
					type: ComponentType.Section,
					components: [text(header)],
					accessory: {
						type: ComponentType.Button,
						style: ButtonStyle.Secondary,
						emoji: getEmojiComponent('Refresh'),
						custom_id: id(ownerId, 'refresh')
					}
				},
				row({
					type: ComponentType.StringSelect,
					custom_id: id(ownerId, 'section'),
					options: SetupSteps.map((section) => ({ label: t(StepNames[section]), value: section, default: section === step }))
				})
			]
		},
		{
			type: ComponentType.Container,
			accent_color: AccentColor,
			components: [
				...StepRenderers[step](context),
				row(
					last
						? {
								type: ComponentType.Button,
								style: ButtonStyle.Success,
								label: t(`${Root}:finish`),
								custom_id: id(ownerId, 'finish', draft.id)
							}
						: { type: ComponentType.Button, style: ButtonStyle.Primary, label: t(StepNames.review), custom_id: id(ownerId, 'goto', '5') },
					{ type: ComponentType.Button, style: ButtonStyle.Secondary, label: t(`${Root}:cancel`), custom_id: id(ownerId, 'cancel') }
				),
				text(`-# ${t(`${Root}:unsaved`)}`)
			]
		}
	];

	return { components, flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2, allowed_mentions: { parse: [] } };
}
