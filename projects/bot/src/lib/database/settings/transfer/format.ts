import { getConfigurableKeys } from '#lib/database/settings/configuration';
import type { SchemaKey, SchemaKeyType } from '#lib/database/settings/schema/SchemaKey';
import type { AutoModerationRule, AutoModerationRuleData, ReadonlyGuildData } from 'wolfstar-database';

/**
 * The version of the file the export of the settings menu writes. It changes when a file of the previous version can no
 * longer be read as it is, which a setting or a field that is added does not do: it is left out of the files that predate it.
 * Version 1 is the file of the bot before V7, which an import still reads, to move a server to this one.
 */
export const ConfigurationFileVersion = 2;

/**
 * The versions an import reads: the one the export writes, and the ones before it, which the parse upgrades.
 */
export const ReadableConfigurationFileVersions: readonly number[] = [1, ConfigurationFileVersion];

/**
 * The most bytes of a file an import reads. The biggest configuration, 25 rules with their lists at the limit, is a
 * fraction of it.
 */
export const MaximumConfigurationFileSize = 1024 * 1024;

export const ConfigurationFileName = 'wolfstar-settings.json';

/**
 * The kinds of value that are the same in every server. A setting of another kind (a role, a channel, a user, a set of
 * them) names something of the server it was written in, so it stays out of the file: an import leaves it as the
 * server it is run in has it.
 *
 * @remarks A type has to be listed here to be exported, so a new kind of setting is not carried across servers until
 * somebody decides that it can be.
 */
const PortableTypes = new Set<SchemaKeyType>([
	'appealThread',
	'boolean',
	'command',
	'commandMatch',
	'float',
	'honeypotAction',
	'integer',
	'language',
	'messageUpdateStyle',
	'number',
	'string',
	'timeFormat',
	'timespan',
	'timezone',
	'url'
]);

/**
 * Whether the value of a setting is the same in every server, so it goes in the file. The settings of the Anti-Nuke
 * never do: only the owner and the immune users write them, and an import is made by an administrator.
 */
export function isPortableKey(key: SchemaKey): boolean {
	return PortableTypes.has(key.type) && !key.name.startsWith('anti-nuke.');
}

/**
 * The settings of the file, by their name (`modules.automod`), in the order the settings menu shows them.
 */
export function getPortableKeys(): SchemaKey[] {
	return [...getConfigurableKeys().values()].filter((key) => isPortableKey(key));
}

/**
 * Finds a setting of the file by its name.
 *
 * @param name - The name of the setting, as the settings menu and the dashboard show it.
 * @returns The setting, `null` when there is none or it is not one of the file.
 */
export function findPortableKey(name: string): SchemaKey | null {
	return getPortableKeys().find((key) => key.name === name) ?? null;
}

/**
 * The settings the bot no longer has, which a file exported before may still hold: an import leaves them out instead of
 * refusing the file. `modules.commands` turned off nothing, the commands are not a module, and `appeals.timeouts` is
 * `appeals.mutes` now, since a timeout is a mute that Discord keeps. The checkpoint of the Join Guard is a stage of the
 * verification now, and the stages are not in the file.
 */
export const RemovedSettings: ReadonlySet<string> = new Set([
	'appeals.questions',
	'appeals.timeouts',
	'join-guard.checkpoint',
	'join-guard.checkpoint-timeout',
	'modules.commands'
]);

/**
 * The fields of a rule of the file. What names something of the server (`ignoredRoles`, `ignoredChannels`,
 * `logChannelId`) and what is of the database (`id`, `guildId`) are not in it.
 */
export const ConfigurationRuleFields = [
	'name',
	'type',
	'enabled',
	'softAction',
	'hardAction',
	'hardActionDuration',
	'thresholdMaximum',
	'thresholdDuration',
	'options',
	'escalation',
	'escalationDuration',
	'response'
] as const satisfies readonly (keyof AutoModerationRuleData)[];

/**
 * A rule as the file holds it.
 */
export type ConfigurationRule = Pick<AutoModerationRuleData, (typeof ConfigurationRuleFields)[number]>;

/**
 * The file the export of the settings menu answers with, and its import reads.
 */
export interface ConfigurationFile {
	version: typeof ConfigurationFileVersion;
	/** When the file was made, as an ISO 8601 date. Informative: an import does not read it. */
	exportedAt: string;
	/** The settings that do not depend on the server, by name. */
	settings: Record<string, unknown>;
	automod: {
		rules: ConfigurationRule[];
	};
}

/**
 * Picks what a rule of the file holds out of a rule.
 */
export function toConfigurationRule(rule: Pick<AutoModerationRule, (typeof ConfigurationRuleFields)[number]>): ConfigurationRule {
	return {
		name: rule.name,
		type: rule.type,
		enabled: rule.enabled,
		softAction: rule.softAction,
		hardAction: rule.hardAction,
		hardActionDuration: rule.hardActionDuration,
		thresholdMaximum: rule.thresholdMaximum,
		thresholdDuration: rule.thresholdDuration,
		options: rule.options,
		escalation: rule.escalation,
		escalationDuration: rule.escalationDuration,
		response: rule.response
	};
}

/**
 * Makes the file of the configuration of a server.
 *
 * @param settings - The settings of the server.
 * @param rules - The auto-moderation rules of the server.
 * @param exportedAt - When the file is made.
 */
export function createConfigurationFile(
	settings: ReadonlyGuildData,
	rules: readonly AutoModerationRule[],
	exportedAt: Date = new Date()
): ConfigurationFile {
	const values: Record<string, unknown> = {};
	for (const key of getPortableKeys()) {
		const value = settings[key.property];
		// The settings are read only, and the file is serialized as it is made:
		values[key.name] = Array.isArray(value) ? [...value] : value;
	}

	return {
		version: ConfigurationFileVersion,
		exportedAt: exportedAt.toISOString(),
		settings: values,
		automod: { rules: rules.map((rule) => toConfigurationRule(rule)) }
	};
}
