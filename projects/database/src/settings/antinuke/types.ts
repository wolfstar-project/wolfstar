import type { Snowflake } from 'discord-api-types/v10';
import type { Models } from '../../index.js';
import type { TableSettingKey } from '../storage.js';
import type { ReadonlyGuildData } from '../types.js';

/**
 * The settings of the Anti-Nuke of a guild, as `GuildData` has them.
 */
export type AntiNukeSettings = Pick<ReadonlyGuildData, TableSettingKey<'GuildAntiNuke'>>;

/**
 * A kind of action the Anti-Nuke counts, each with its own threshold, as the `AntiNukeCategory` enum stores it.
 */
export type AntiNukeCategory = Models.public_GuildAntiNukePolicy['category'];

/**
 * The values of {@linkcode AntiNukeCategory}, in the order the bot lists them.
 */
export const AntiNukeCategories = [
	'Channels',
	'Roles',
	'Members',
	'Webhooks',
	'Expressions',
	'Bots',
	'Server'
] as const satisfies readonly AntiNukeCategory[];

/**
 * What the Anti-Nuke does to who crossed a threshold, as the `AntiNukePunishment` enum stores it.
 */
export type AntiNukePunishment = Models.public_GuildAntiNukePolicy['punishment'];

/**
 * The values of {@linkcode AntiNukePunishment}, the mildest first.
 */
export const AntiNukePunishments = ['StripRoles', 'Timeout', 'Kick', 'Ban'] as const satisfies readonly AntiNukePunishment[];

/**
 * What the bot managed to do about an incident: it punished, it tried and failed (Discord refused, or the target is out
 * of its reach), or it only reported (a bot that is not watched).
 */
export type AntiNukeOutcome = Models.public_AntiNukeIncident['outcome'];

/**
 * How an incident was closed by a trusted user.
 */
export type AntiNukeResolution = NonNullable<Models.public_AntiNukeIncident['resolution']>;

/**
 * How a guild treats one category of actions: whether it is counted, how many within how many seconds cross the
 * threshold, and what is done then.
 */
export interface AntiNukePolicy {
	readonly category: AntiNukeCategory;
	readonly enabled: boolean;
	readonly threshold: number;
	/**
	 * The window the actions are counted in, in seconds.
	 */
	readonly window: number;
	readonly punishment: AntiNukePunishment;
	/**
	 * How long a timeout lasts, in seconds; `null` for the other punishments.
	 */
	readonly duration: number | null;
}

/**
 * The limits of a policy a guild can set.
 */
export const AntiNukeThresholdLimits = { minimum: 1, maximum: 100 } as const;
export const AntiNukeWindowLimits = { minimum: 10, maximum: 3600 } as const;
export const AntiNukeTimeoutLimits = { minimum: 60, maximum: 2_419_200 } as const;

/**
 * The most immune users and immune roles a guild has.
 */
export const MaximumAntiNukeImmuneEntries = 25;

/**
 * How long an incident is kept, in milliseconds: 90 days.
 */
export const AntiNukeIncidentLifetime = 90 * 24 * 60 * 60 * 1000;

/**
 * The most entries an incident keeps: the ones after are counted, not listed.
 */
export const MaximumAntiNukeIncidentEntries = 50;

/**
 * The policy of a category a guild did not set, which the bot keeps and never writes, so a change reaches every guild.
 * They are a first guess: a category is crossed by a handful of actions in a minute, adding a bot is not counted.
 */
export const DefaultAntiNukePolicies: Readonly<Record<AntiNukeCategory, AntiNukePolicy>> = {
	Channels: { category: 'Channels', enabled: true, threshold: 4, window: 60, punishment: 'StripRoles', duration: null },
	Roles: { category: 'Roles', enabled: true, threshold: 4, window: 60, punishment: 'StripRoles', duration: null },
	Members: { category: 'Members', enabled: true, threshold: 10, window: 60, punishment: 'StripRoles', duration: null },
	Webhooks: { category: 'Webhooks', enabled: true, threshold: 4, window: 60, punishment: 'StripRoles', duration: null },
	Expressions: { category: 'Expressions', enabled: true, threshold: 6, window: 60, punishment: 'StripRoles', duration: null },
	Bots: { category: 'Bots', enabled: false, threshold: 1, window: 60, punishment: 'Kick', duration: null },
	Server: { category: 'Server', enabled: true, threshold: 3, window: 60, punishment: 'StripRoles', duration: null }
};

/**
 * Whether a value is a category of the Anti-Nuke.
 */
export function isAntiNukeCategory(value: unknown): value is AntiNukeCategory {
	return typeof value === 'string' && (AntiNukeCategories as readonly string[]).includes(value);
}

/**
 * Whether a value is a punishment of the Anti-Nuke.
 */
export function isAntiNukePunishment(value: unknown): value is AntiNukePunishment {
	return typeof value === 'string' && (AntiNukePunishments as readonly string[]).includes(value);
}

/**
 * An action of an incident, as its row keeps it.
 */
export interface AntiNukeIncidentEntry {
	/**
	 * The ID of the audit log entry, or of the case for an action the bot took for a moderator.
	 */
	readonly id: string;
	/**
	 * The `AuditLogEvent` of the action.
	 */
	readonly action: number;
	readonly targetId: string | null;
	readonly targetName: string | null;
	/**
	 * When the bot learned of it, in milliseconds.
	 */
	readonly at: number;
}

/**
 * An incident of the Anti-Nuke.
 */
export interface AntiNukeIncident {
	readonly id: string;
	readonly guildId: Snowflake;
	readonly executorId: Snowflake;
	readonly category: AntiNukeCategory;
	readonly punishment: AntiNukePunishment | null;
	readonly outcome: AntiNukeOutcome;
	readonly detail: string | null;
	readonly entries: readonly AntiNukeIncidentEntry[];
	/**
	 * How many actions the executor made, the ones past {@linkcode MaximumAntiNukeIncidentEntries} and the ones an entry
	 * stands for (a prune of members) included.
	 */
	readonly actionCount: number;
	readonly takenRoles: readonly Snowflake[];
	readonly caseId: number | null;
	readonly channelId: Snowflake | null;
	readonly messageId: Snowflake | null;
	readonly resolution: AntiNukeResolution | null;
	readonly resolvedBy: Snowflake | null;
	readonly createdAt: number;
	readonly resolvedAt: number | null;
}

/**
 * What a new incident is recorded with.
 */
export interface AntiNukeIncidentCreateData {
	readonly executorId: Snowflake;
	readonly category: AntiNukeCategory;
	readonly punishment: AntiNukePunishment | null;
	readonly outcome: AntiNukeOutcome;
	readonly detail: string | null;
	readonly entries: readonly AntiNukeIncidentEntry[];
	/**
	 * How many actions crossed the threshold.
	 */
	readonly actionCount: number;
	readonly takenRoles: readonly Snowflake[];
	readonly caseId: number | null;
}
