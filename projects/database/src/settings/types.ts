import type { DeepReadonly, PickByValue } from '@sapphire/utilities';
import type { APIGuildMember } from 'discord-api-types/v10';
import type { Snowflake } from 'discord-api-types/v10';
import type { Models } from '../index.js';
import type { StoredGuildData } from './columns.js';
import type { Access } from './access.js';

/** A Twemoji or a custom emoji, serialized the way the settings store it. */
export type SerializedEmoji = string & { __TYPE__: 'SerializedEmoji' };

/**
 * A hard action as the `GuildAutoModerationHardAction` enum stores it. The enum still has `Timeout`, which a native
 * enum cannot drop: a mute is a timeout when the guild lets it be one, see {@linkcode normalizeAutoModerationHardAction}.
 */
export type StoredAutoModerationHardAction = Models.public_GuildAutoModerationRule['hardAction'];

/**
 * The hard action an auto-moderation rule, an escalation step or a threshold of warnings takes. `Timeout` is no longer
 * one: it is a `Mute`, which times the member out when the guild has `moderationMuteTimeout` and the duration fits.
 */
export type AutoModerationHardAction = Exclude<StoredAutoModerationHardAction, 'Timeout'>;

/**
 * Reads a hard action as it is stored, a `Timeout` saved before it was merged into `Mute` being a `Mute`.
 * @param action The stored hard action.
 */
export function normalizeAutoModerationHardAction(action: StoredAutoModerationHardAction): AutoModerationHardAction {
	return action === 'Timeout' ? 'Mute' : action;
}

/**
 * What is done to who writes in the honeypot channel of a guild, as the `HoneypotAction` enum stores it. A `Softban`
 * bans and unbans, which removes the member and deletes what they sent in every channel.
 */
export type HoneypotAction = Models.public_GuildHoneypot['action'];

/**
 * The values of {@linkcode HoneypotAction}, the mildest first, in the order the settings offer them.
 */
export const HoneypotActions = ['Kick', 'Softban', 'Ban'] as const satisfies readonly HoneypotAction[];

/**
 * How the log of an edited message shows the change, as the `MessageUpdateStyle` enum stores it: `Difference` is one
 * text with the removed and the added parts marked, `Separate` the content before and the content after, each in a
 * block of its own.
 */
export type MessageUpdateStyle = Models.public_GuildLogsOptions['messageUpdateStyle'];

/**
 * The values of {@linkcode MessageUpdateStyle}, in the order the settings offer them.
 */
export const MessageUpdateStyles = ['Difference', 'Separate'] as const satisfies readonly MessageUpdateStyle[];

/**
 * How a guild wants the dates and times the bot writes to look, by the name of the style of the Discord timestamp
 * (`<t:…:f>`) it is shown with: the member sees it in their own language and time zone. A relative time (`in 3 days`) is
 * not one of them, since it is what the bot shows when a time is about to come, not how a date is written.
 */
export type TimeFormat = 'ShortTime' | 'LongTime' | 'ShortDate' | 'LongDate' | 'ShortDateTime' | 'LongDateTime';

/**
 * The values of {@linkcode TimeFormat}, in the order the settings offer them. `ShortDateTime` is the one a guild has
 * until it chooses another.
 */
export const TimeFormats = [
	'ShortDateTime',
	'LongDateTime',
	'ShortDate',
	'LongDate',
	'ShortTime',
	'LongTime'
] as const satisfies readonly TimeFormat[];

/**
 * Whether a value is one of the {@linkcode TimeFormats}.
 */
export function isTimeFormat(value: unknown): value is TimeFormat {
	return typeof value === 'string' && (TimeFormats as readonly string[]).includes(value);
}

/**
 * The settings of a guild, flattened from the normalized Prisma 8 tables (`Guild`, `Modules`, `GuildRoles`, …).
 *
 * Every key is prefixed by the table it is stored in. The keys stored in a column, and their types, are derived from
 * the `Columns` map of `./columns.ts` and from the models of the contract; the one declared here is stored in a table
 * of its own. Snowflakes are kept as strings; they are converted from and to `bigint` at the storage boundary.
 */
export interface GuildData extends StoredGuildData {
	id: Snowflake;

	// StickyRole
	stickyRoles: StickyRole[];
}

export type GuildDataKey = keyof GuildData;
export type GuildDataValue = GuildData[GuildDataKey];

export type ReadonlyGuildData = DeepReadonly<GuildData>;
export type ReadonlyGuildDataValue = DeepReadonly<GuildDataValue>;

export type GuildSettingsOfType<T> = PickByValue<GuildData, T>;

export type CommandLogData = Models.public_CommandLog;
export type ModerationData = Models.public_ModerationAction;
export type UserData = Models.public_User;

export type DashboardAuditAction =
	| 'guild.settings.update'
	| 'guild.settings.add'
	| 'guild.settings.remove'
	| 'guild.settings.access-denied'
	| 'guild.command.execute';

export type AuditOutcome = 'success' | 'failure' | 'denied';

export interface DashboardAuditChanges {
	added?: Record<string, unknown>;
	removed?: Record<string, unknown>;
	changed?: Record<string, { from: unknown; to: unknown }>;
}

export interface AuditEventChanges {
	before?: Record<string, unknown>;
	after?: Record<string, unknown>;
}

export interface DashboardAuditEntry {
	id: string;
	guildId: string;
	action: DashboardAuditAction;
	outcome: AuditOutcome;
	member: APIGuildMember;
	changes: DashboardAuditChanges;
	reason: string | null;
	timestamp: string;
}

/**
 * An entry of `permissions.users` or `permissions.roles`: a legacy permission node, the commands a member or a role is
 * allowed or denied, or a dashboard access rule, told apart by its `dashboard` key (see `access.ts`).
 */
export interface PermissionsNode {
	allow: readonly Snowflake[];
	deny: readonly Snowflake[];
	id: Snowflake;
	/** Set on a dashboard access rule only, whose `allow` and `deny` are empty. */
	dashboard?: Access;
}

/**
 * An entry of the `reactionRoles` setting.
 */
export interface ReactionRole {
	emoji: SerializedEmoji;
	/**
	 * The message the reaction role is bound to, or `null` if it applies to every message of {@linkcode ReactionRole.channel}.
	 */
	message: Snowflake | null;
	channel: Snowflake;
	role: Snowflake;
}

export interface UniqueRoleSet {
	name: string;
	roles: readonly Snowflake[];
}

export interface StickyRole {
	roles: readonly Snowflake[];
	user: Snowflake;
}

// Named apart from the namespace member below: inside `PrismaJson` the name would refer to itself, a circular alias in the declarations.
type AuditEventChangesShape = AuditEventChanges;

declare global {
	namespace PrismaJson {
		type PermissionNodeEntries = PermissionsNode[];
		type UniqueRoleSetEntries = UniqueRoleSet[];
		type AuditEventChanges = AuditEventChangesShape;
		type AutoModerationRuleOptions = import('./automod/types.js').AutoModerationRuleOptions;
		type AutoModerationRuleEscalation = import('./automod/types.js').AutoModerationRuleEscalationStep[];
		type MessageHistoryMessages = import('./histories/storage.js').MessageHistoryMessage[];
		type ModerationCaseEditChanges = import('./cases/types.js').ModerationCaseChange[];
		type AppealFormQuestions = import('./appeals/types.js').AppealQuestion[];
		type AppealAnswers = import('./appeals/types.js').AppealAnswer[];
		type AntiNukeIncidentEntries = import('./antinuke/types.js').AntiNukeIncidentEntry[];
	}
}

/**
 * The most characters a custom response of a moderation command (`moderation.response-*`) has.
 */
export const MaximumModerationResponseLength = 200;
