import { Emojis } from '#utils/emojis';
import { getSchemaChannelTypes } from '#lib/database/settings/schema/channelTypes';
import type { SchemaGroup } from '#lib/database/settings/schema/SchemaGroup';
import type { SchemaKey } from '#lib/database/settings/schema/SchemaKey';
import {
	getConfigurableGroups,
	getConfigurableKeys,
	getSchemaPath,
	getSettingName,
	isSchemaGroup,
	type SchemaDataKey,
	type Serializer
} from '#lib/database';
import { AppealThreadModes, isTimeFormat, MessageUpdateStyles, TimeFormats, type ReadonlyGuildData, type TimeFormat } from 'wolfstar-database';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { channelMention, inlineCode, roleMention, time, TimestampStyles } from '@discordjs/formatters';
import { isNullish, isNullishOrEmpty, toTitleCase } from '@sapphire/utilities';
import { getLanguageCoverages, MinimumLanguageCoverage } from '#lib/i18n/coverage';
import { container } from '@wolfstar/http-framework';
import type { ChannelType } from 'discord-api-types/v10';

/**
 * The path of the group of the switches of the modules, the page of the menu that lists every module.
 */
export const ModulesGroupPath = 'modules';

/**
 * The switches of the modules that have a table of their own, not a flag of `Modules`. The page of the modules lists
 * them after the flags, as the dashboard does.
 */
export const OwnTableModuleSwitches = [
	'appealsEnabled',
	'joinGuardEnabled',
	'antiNukeEnabled',
	'antiRaidEnabled',
	'onboardingEnabled'
] as const satisfies readonly SchemaDataKey[];

/**
 * The keys of {@linkcode OwnTableModuleSwitches}.
 */
export function getOwnTableModuleSwitches(): SchemaKey[] {
	const keys = getConfigurableKeys();
	return OwnTableModuleSwitches.map((property) => keys.get(property)!);
}

/**
 * How a key is displayed and edited:
 *
 * - `boolean`: toggled with its button.
 * - `role` and `channel`: picked from a select menu under the description of the key.
 * - `language` and `choice`: picked from the select menu of a modal, with the current value selected.
 * - `timezone`: picked from the select menus of a modal, one for each group of zones.
 * - `number` and `text`: written in a modal, one value per line for the keys that hold a list.
 * - `readonly`: displayed only, the menu has no editor for its type.
 */
export type SettingKind = 'boolean' | 'role' | 'channel' | 'language' | 'choice' | 'timezone' | 'number' | 'text' | 'readonly';

export function getSettingKind(key: SchemaKey): SettingKind {
	switch (key.type) {
		case 'boolean':
			return 'boolean';
		case 'role':
		case 'manageableRole':
			return 'role';
		case 'guildTextChannel':
		case 'guildLogChannel':
		case 'guildVoiceChannel':
		case 'guildCategoryChannel':
		case 'categoryOrTextChannel':
		case 'lockdownChannel':
			return 'channel';
		case 'language':
			return 'language';
		case 'appealThread':
		case 'messageUpdateStyle':
		case 'timeFormat':
			return 'choice';
		case 'timezone':
			return 'timezone';
		case 'integer':
		case 'number':
		case 'float':
			return 'number';
		// The serializers of these have no parser, they are only configurable on the dashboard:
		case 'notAllowed':
		case 'permissionNode':
		case 'reactionRole':
		case 'stickyRole':
			return 'readonly';
		default:
			return 'text';
	}
}

/**
 * The types of channel a key accepts, for the channel select menu.
 */
export function getSettingChannelTypes(key: SchemaKey): ChannelType[] {
	return getSchemaChannelTypes(key.type);
}

/**
 * The values a `choice` key accepts, in the order its select menu lists them.
 */
export function getSettingChoices(key: SchemaKey): readonly string[] {
	switch (key.type) {
		case 'appealThread':
			return AppealThreadModes;
		case 'messageUpdateStyle':
			return MessageUpdateStyles;
		case 'timeFormat':
			return TimeFormats;
		default:
			return [];
	}
}

/**
 * The name of one of the values of a `choice` key, translated.
 */
export function getSettingChoiceLabel(t: Translator, key: SchemaKey, value: unknown): string {
	switch (key.type) {
		case 'appealThread':
			return t(`serializers:appealThread${String(value)}` as TranslationKey);
		case 'messageUpdateStyle':
			return t(`serializers:messageUpdateStyle${String(value)}` as TranslationKey);
		case 'timeFormat':
			return t(`serializers:timeFormat${String(value)}` as TranslationKey);
		default:
			return String(value);
	}
}

/**
 * The most values Discord lets a select menu hold.
 */
export const MaximumSelectValues = 25;

/**
 * The most values a key that holds a list accepts, the smallest of its own maximum and of what its editor can hold.
 */
export function getSettingMaximumValues(key: SchemaKey) {
	const kind = getSettingKind(key);
	const limit = kind === 'role' || kind === 'channel' ? MaximumSelectValues : MaximumTextValues;
	return Math.min(key.maximum ?? limit, limit);
}

const MaximumTextValues = 100;

/**
 * The modules the dashboard and the menu call by another name than their path: the `logs` keys are the Events module,
 * and `anti-nuke` keeps its hyphen. The path stays as it is, it is what the exports of the settings and the `/settings` keys name.
 */
const ModuleTitles: Readonly<Record<string, string>> = { logs: 'Events', 'anti-nuke': 'Anti-Nuke', 'anti-raid': 'Anti-Raid' };

/**
 * The title of a group, from the last part of its path: `ignored-roles` is `Ignored Roles`. A module that has a name
 * of its own, see {@linkcode ModuleTitles}, is called by it.
 */
export function getSettingTitle(group: SchemaGroup) {
	const module = ModuleTitles[getSchemaPath(group)];
	if (module !== undefined) return module;

	return group.key
		.split('-')
		.map((part) => toTitleCase(part))
		.join(' ');
}

/**
 * The translated title of a key, `rolesMuted` being `Muted Role`.
 */
export function getSettingKeyTitle(t: Translator, key: SchemaKey) {
	return getSettingName(t, key.property);
}

/**
 * What of a key is experimental, `null` when nothing is: the channel of a log can be a thread, or a post of a forum,
 * which is not tested in every case yet.
 *
 * @param key - The key.
 * @returns The key of the text that says it, in `commands/conf`.
 */
export function getSettingExperimentalNote(key: SchemaKey): 'commands/conf:menuExperimentalThreads' | null {
	return key.type === 'guildLogChannel' ? 'commands/conf:menuExperimentalThreads' : null;
}

/**
 * The keys of a group the menu shows, that is the ones that are not only configurable on the dashboard.
 */
export function getVisibleKeys(group: SchemaGroup, recursive = false): SchemaKey[] {
	const keys: SchemaKey[] = [];
	for (const entry of group.values()) {
		if (isSchemaGroup(entry)) {
			if (recursive) keys.push(...getVisibleKeys(entry, true));
		} else if (!entry.dashboardOnly) {
			keys.push(entry);
		}
	}

	return keys;
}

/**
 * The keys the reset button of the page of a group resets: the keys of the group and of its groups, but on the page of
 * the root, which only holds its own (the modules are reset one by one). The page of the modules also lists the
 * switches of {@linkcode OwnTableModuleSwitches}, which belong to other groups, so it resets them too.
 *
 * @param group - The group of the page.
 */
export function getResetKeys(group: SchemaGroup): SchemaKey[] {
	const keys = getVisibleKeys(group, group.parent !== null);
	return getSchemaPath(group) === ModulesGroupPath ? [...keys, ...getOwnTableModuleSwitches()] : keys;
}

/**
 * The groups of a group that hold at least one key the menu shows.
 */
export function getVisibleGroups(group: SchemaGroup): SchemaGroup[] {
	return [...group.values()].filter((entry): entry is SchemaGroup => isSchemaGroup(entry) && getVisibleKeys(entry, true).length > 0);
}

/**
 * Resolves the group of a path, the root one for an empty path.
 */
export function resolveSettingGroup(path: string): SchemaGroup | null {
	if (path === '') return getConfigurableGroups();

	const value = getConfigurableGroups().getPathString(path);
	return !isNullish(value) && isSchemaGroup(value) ? value : null;
}

/**
 * The most characters of a displayed value, so that a page of them fits in a message.
 */
const MaximumDisplayLength = 300;

/**
 * Formats the value of a key for the menu.
 *
 * @param t - The function to translate with.
 * @param key - The key to display the value of.
 * @param settings - The settings of the guild.
 */
export function displaySettingValue(t: Translator, key: SchemaKey, settings: ReadonlyGuildData): string {
	const value = settings[key.property] as unknown;

	if (key.array) {
		const values = (value ?? []) as readonly unknown[];
		if (values.length === 0) return t('commands/conf:menuValueNone');

		const displayed: string[] = [];
		let length = 0;
		for (const entry of values) {
			const text = displaySingleValue(t, key, entry);
			if (length + text.length > MaximumDisplayLength) break;
			displayed.push(text);
			length += text.length + 2;
		}

		const hidden = values.length - displayed.length;
		const list = displayed.join(', ');
		return hidden === 0 ? list : `${list} ${t('commands/conf:menuValueMore', { count: hidden })}`;
	}

	return isNullish(value) || value === '' ? t('commands/conf:settingNotSet') : displaySingleValue(t, key, value);
}

function displaySingleValue(t: Translator, key: SchemaKey, value: unknown): string {
	switch (getSettingKind(key)) {
		case 'boolean':
			return `${value ? Emojis.Checked : Emojis.Unchecked} ${t(value ? 'commands/conf:menuValueEnabled' : 'commands/conf:menuValueDisabled')}`;
		case 'role':
			return roleMention(String(value));
		case 'channel':
			return channelMention(String(value));
		case 'language':
			return `${getLanguageName(String(value))} (${inlineCode(String(value))})`;
		case 'choice':
			// The time is shown the way the format writes it, as Discord draws it for whoever reads the menu:
			return key.type === 'timeFormat' && isTimeFormat(value)
				? `${getSettingChoiceLabel(t, key, value)} (${time(new Date(), TimestampStyles[value])})`
				: getSettingChoiceLabel(t, key, value);
		case 'number':
			return String(value);
		default:
			return typeof value === 'string' || typeof value === 'number' ? inlineCode(String(value)) : inlineCode(JSON.stringify(value));
	}
}

/**
 * The name of a language in that language, its code when the runtime does not know it.
 */
export function getLanguageName(code: string) {
	try {
		const name = new Intl.DisplayNames([code], { type: 'language' }).of(code);
		return isNullishOrEmpty(name) ? code : toTitleCase(name);
	} catch {
		return code;
	}
}

/**
 * The flag of the country a language is mostly spoken in, for its option in a select menu: `it` is Italy, `en-GB` the
 * United Kingdom. A globe when the runtime does not know the region, which a language like Esperanto has none of.
 */
export function getLanguageFlag(code: string) {
	try {
		const { region } = new Intl.Locale(code).maximize();
		if (region === undefined || !/^[A-Z]{2}$/.test(region)) return '🌐';
		// A flag is the two regional indicator letters of its country code:
		return String.fromCodePoint(...[...region].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65));
	} catch {
		return '🌐';
	}
}

/**
 * The moment every example of a time format shows, which is not today so the examples do not change from a day to the
 * next: the 20th of April 2021, 16:20:30 UTC.
 */
const TimeFormatExampleDate = new Date(Date.UTC(2021, 3, 20, 16, 20, 30));

const TimeFormatExampleOptions: Record<TimeFormat, { date?: Intl.DateTimeFormatOptions; time?: Intl.DateTimeFormatOptions }> = {
	ShortTime: { time: { hour: 'numeric', minute: '2-digit' } },
	LongTime: { time: { hour: 'numeric', minute: '2-digit', second: '2-digit' } },
	ShortDate: { date: { day: '2-digit', month: '2-digit', year: 'numeric' } },
	LongDate: { date: { dateStyle: 'long' } },
	ShortDateTime: { date: { dateStyle: 'long' }, time: { hour: 'numeric', minute: '2-digit' } },
	LongDateTime: { date: { dateStyle: 'full' }, time: { hour: 'numeric', minute: '2-digit' } }
};

/**
 * Writes a time format as Discord draws it, for the example next to it in a select menu, where a timestamp cannot be
 * shown: `LongDate` is `20 April 2021`. It is written in the language the user reads the menu in, with the date of
 * {@linkcode TimeFormatExampleDate} in UTC.
 *
 * @param format - The time format.
 * @param locale - The language to write it in, `en-US` when the runtime does not know it.
 */
export function getTimeFormatExample(format: TimeFormat, locale = 'en-US') {
	const { date, time: timeOptions } = TimeFormatExampleOptions[format];
	const write = (options: Intl.DateTimeFormatOptions) => {
		try {
			return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(TimeFormatExampleDate);
		} catch {
			return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(TimeFormatExampleDate);
		}
	};

	return [date, timeOptions]
		.filter((options): options is Intl.DateTimeFormatOptions => options !== undefined)
		.map(write)
		.join(' ');
}

/**
 * The languages the bot is translated to, which are the values the `language` keys accept.
 */
export function getAvailableLanguages(): string[] {
	return [...container.i18n.languages.keys()].sort();
}

/**
 * The languages the settings menu offers: the ones that translate more than {@linkcode MinimumLanguageCoverage} of
 * `en-US`, and the one the server has, so the menu still shows it as picked. A language with less can still be set on
 * the dashboard.
 *
 * @param stored - The language the server has.
 */
export function getSelectableLanguages(stored: string | null): string[] {
	const coverages = getLanguageCoverages();
	return getAvailableLanguages().filter((code) => code === stored || (coverages.get(code) ?? 0) > MinimumLanguageCoverage);
}

/**
 * The result of reading a value for a key: the value to store, or the translated reason it is not valid.
 */
export type ParsedSetting = { ok: true; value: unknown } | { ok: false; error: string };

/**
 * Parses what a user wrote in the modal of a `number` or `text` key, with the serializer of the key.
 *
 * @remarks
 *
 * An empty input resets the key to its default. A key that holds a list takes one value per line, and the list
 * replaces the stored one.
 *
 * @param context - The context of the serializer.
 * @param input - What the user wrote.
 */
export async function parseSettingInput(context: Serializer.UpdateContext, input: string): Promise<ParsedSetting> {
	const { entry: key, t } = context;
	const trimmed = input.trim();
	if (trimmed === '') return { ok: true, value: key.default };
	if (!key.array) return parseSettingValue(context, trimmed);

	const lines = trimmed.split('\n').filter((line) => line.trim() !== '');
	const { serializer } = key;
	const values: unknown[] = [];
	for (const line of lines) {
		const parsed = await parseSettingValue(context, line);
		if (!parsed.ok) return parsed;
		if (!values.some((value) => serializer.equals(value as never, parsed.value as never))) values.push(parsed.value);
	}

	const maximum = getSettingMaximumValues(key);
	if (values.length > maximum)
		return { ok: false, error: t('commands/conf:menuTooManyValues', { name: getSettingKeyTitle(t, key), max: maximum }) };

	return { ok: true, value: values };
}

async function parseSettingValue(context: Serializer.UpdateContext, input: string): Promise<ParsedSetting> {
	const result = await context.entry.serializer.parse(input, context);
	return result.match<ParsedSetting, ParsedSetting>({
		ok: (value) => ({ ok: true, value }),
		err: (error) => ({ ok: false, error: error.message })
	});
}

/**
 * Validates the values picked in the select menu of a key, with the serializer of the key.
 *
 * @param context - The context of the serializer.
 * @param values - The picked values.
 * @returns The value to store: the list for the keys that hold one, otherwise the value, or the default of the key when
 * the selection was cleared.
 */
export async function validateSettingPick(context: Serializer.UpdateContext, values: readonly string[]): Promise<ParsedSetting> {
	const { entry: key, t } = context;
	const { serializer } = key;

	for (const value of values) {
		try {
			if (!(await serializer.isValid(value as never, context))) {
				return { ok: false, error: t('commands/conf:menuInvalidValue', { name: getSettingKeyTitle(t, key) }) };
			}
		} catch (error) {
			// The serializers throw the translated reason:
			return { ok: false, error: typeof error === 'string' ? error : error instanceof Error ? error.message : String(error) };
		}
	}

	if (key.array) return { ok: true, value: [...values] };
	return { ok: true, value: values[0] ?? key.default };
}
