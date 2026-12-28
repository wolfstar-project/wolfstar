import type { models } from '../generated/prisma/contract.js';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * The tables a guild's settings are spread across, in foreign-key order: every table references the one it follows
 * (`Modules` → `Guild`, `GuildAutoModeration` → `Modules`, …),
 * so creating them in this order always satisfies the constraints.
 */
export const Tables = [
	'Guild',
	'Modules',
	'GuildAppeals',
	'GuildAutoModeration',
	'GuildCommands',
	'GuildHoneypot',
	'GuildJoinGuard',
	'GuildAntiNuke',
	'GuildAntiRaid',
	'GuildOnboarding',
	'GuildLogs',
	'GuildLogsOptions',
	'GuildModeration',
	'GuildPermissions',
	'GuildReports',
	'GuildRoles'
] as const;

export type TableName = (typeof Tables)[number];

/**
 * The row of a table, as the contract types it.
 */
export type TableRow<Table extends TableName> = (typeof models)['public'][Table];

/**
 * How a value is converted between a setting and its column:
 * - `value`: stored as-is (strings, numbers, booleans, enums, JSON);
 * - `snowflake`: a nullable `BigInt` column, a `string | null` setting;
 * - `snowflakes`: a `BigInt[]` or `BigInt?[]` column, a `string[]` setting;
 * - `boolean`: a nullable `Boolean` column (`enabled`) read as `false` when unset.
 */
export type ColumnKind = 'value' | 'snowflake' | 'snowflakes' | 'boolean';

export interface Column<Table extends TableName = TableName, Name extends string = string, Kind extends ColumnKind = ColumnKind> {
	table: Table;
	column: Name;
	kind: Kind;
}

/**
 * The type a setting has for the type of its column and the way it is converted. A kind that does not fit the column
 * (a `snowflake` on a column that is not a `BigInt`, …) gives `never`, so the mistake shows where the setting is used.
 */
export type SettingValue<Value, Kind extends ColumnKind> = Kind extends 'snowflake'
	? [Value] extends [bigint | null]
		? Snowflake | Extract<Value, null>
		: never
	: Kind extends 'snowflakes'
		? [Value] extends [ReadonlyArray<bigint | null>]
			? Snowflake[]
			: never
		: Kind extends 'boolean'
			? [Value] extends [boolean | null]
				? boolean
				: never
			: Value extends ReadonlyArray<infer Element>
				? Array<NonNullable<Element>>
				: Value;

type ColumnEntries<Table extends TableName> = Record<
	string,
	readonly [column: Exclude<keyof TableRow<Table>, symbol | number | 'id'>, kind: ColumnKind]
>;

type ColumnsOf<Table extends TableName, Entries extends ColumnEntries<Table>> = {
	[Key in keyof Entries]: Column<Table, Entries[Key][0], Entries[Key][1]>;
};

/**
 * Maps settings to columns of a table. The columns are checked against the contract: a name the table does not have
 * does not compile.
 */
function columns<const Table extends TableName, const Entries extends ColumnEntries<Table>>(table: Table, entries: Entries) {
	return Object.fromEntries(Object.entries(entries).map(([key, [column, kind]]) => [key, { table, column, kind }])) as ColumnsOf<Table, Entries>;
}

/**
 * Where every setting of a guild is stored. The settings of `GuildData` and their types come from this map and from
 * the contract: to add one, add its column here, its default in `./constants.ts` and its key in the
 * `configuration.ts` of the bot.
 */
export const Columns = {
	...columns('Guild', {
		language: ['language', 'value'],
		timezone: ['timezone', 'value'],
		timeFormat: ['timeFormat', 'value'],
		ephemeralResponses: ['ephemeralResponses', 'value'],
		updatesChannel: ['updatesChannelId', 'snowflake']
	}),
	...columns('Modules', {
		modulesAutomod: ['automod', 'value'],
		modulesModeration: ['moderation', 'value'],
		modulesLogs: ['logs', 'value'],
		modulesRoles: ['roles', 'value'],
		modulesAutodelete: ['autodelete', 'value'],
		modulesAutopurge: ['autopurge', 'value'],
		modulesAutomessage: ['automessage', 'value'],
		modulesReports: ['reports', 'value'],
		modulesHoneypot: ['honeypot', 'value']
	}),
	...columns('GuildAutoModeration', {
		automodChannel: ['channelId', 'snowflake'],
		automodTrackNative: ['trackNative', 'value']
	}),
	...columns('GuildCommands', {
		commandsDisabled: ['disabled', 'value'],
		commandsDisabledChannels: ['disabledChannels', 'snowflakes'],
		commandsRestrictions: ['disabledInChannels', 'value']
	}),
	...columns('GuildHoneypot', {
		honeypotChannel: ['channelId', 'snowflake'],
		honeypotLogChannel: ['logChannelId', 'snowflake'],
		honeypotAction: ['action', 'value'],
		honeypotDirectMessage: ['directMessage', 'value'],
		honeypotWarning: ['warning', 'value'],
		honeypotRandomName: ['randomName', 'value'],
		honeypotKeepActive: ['keepActive', 'value'],
		honeypotForwardMessage: ['forwardMessage', 'value'],
		honeypotTimeoutFirst: ['timeoutFirst', 'value'],
		honeypotRecentDelete: ['recentDelete', 'value'],
		honeypotChaosName: ['chaosName', 'value'],
		honeypotEnsureDeletion: ['ensureDeletion', 'value'],
		honeypotChannels: ['channels', 'snowflakes'],
		honeypotReinvite: ['reinvite', 'value'],
		honeypotRecreate: ['recreate', 'value']
	}),
	...columns('GuildJoinGuard', {
		joinGuardEnabled: ['enabled', 'value'],
		joinGuardLogChannel: ['logChannelId', 'snowflake'],
		joinGuardDirectMessage: ['directMessage', 'value'],
		joinGuardDirectMessageContent: ['directMessageContent', 'value'],
		joinGuardCheckpoint: ['checkpoint', 'value'],
		joinGuardPendingRole: ['pendingRoleId', 'snowflake'],
		joinGuardVerifiedRole: ['verifiedRoleId', 'snowflake'],
		joinGuardCheckpointChannel: ['checkpointChannelId', 'snowflake'],
		// The bot's own: the message of the checkpoint button it posted, which the website never writes.
		joinGuardCheckpointMessage: ['checkpointMessageId', 'snowflake'],
		joinGuardCheckpointTimeout: ['checkpointTimeout', 'value'],
		joinGuardMinimumTrust: ['minimumTrust', 'value'],
		joinGuardCaptcha: ['captcha', 'value'],
		joinGuardConnections: ['connections', 'value'],
		joinGuardSharedBans: ['sharedBans', 'value'],
		joinGuardAllowedUsers: ['allowedUsers', 'snowflakes'],
		joinGuardAllowedRoles: ['allowedRoles', 'snowflakes']
	}),
	// The policies and the incidents are rows of their own, see `settings/antinuke/storage.ts`:
	...columns('GuildAntiNuke', {
		antiNukeEnabled: ['enabled', 'value'],
		antiNukeLogChannel: ['logChannelId', 'snowflake'],
		antiNukeAlertRole: ['alertRoleId', 'snowflake'],
		antiNukeNotifyOwner: ['notifyOwner', 'value'],
		antiNukeWatchBots: ['watchBots', 'value'],
		antiNukeImmuneUsers: ['immuneUsers', 'snowflakes'],
		antiNukeImmuneRoles: ['immuneRoles', 'snowflakes']
	}),
	...columns('GuildAntiRaid', {
		antiRaidEnabled: ['enabled', 'value'],
		antiRaidLogChannel: ['logChannelId', 'snowflake'],
		antiRaidAlertRole: ['alertRoleId', 'snowflake'],
		antiRaidThreshold: ['threshold', 'value'],
		antiRaidWindow: ['window', 'value'],
		antiRaidDuration: ['duration', 'value'],
		antiRaidKickMembers: ['kickMembers', 'value'],
		antiRaidNativeBlock: ['nativeBlock', 'value'],
		antiRaidLockdown: ['lockdown', 'value'],
		antiRaidRaiseVerification: ['raiseVerification', 'value'],
		antiRaidSlowmode: ['slowmode', 'value']
	}),
	// Only the switch: the log channel, the message and the stages are written with the revision of the row, see
	// `settings/onboarding/storage.ts`.
	...columns('GuildOnboarding', {
		onboardingEnabled: ['enabled', 'value']
	}),
	...columns('GuildLogs', {
		logsMemberAdd: ['memberAdd', 'snowflake'],
		logsMemberRemove: ['memberRemove', 'snowflake'],
		logsMemberNicknameUpdate: ['memberNicknameUpdate', 'snowflake'],
		logsMemberUsernameUpdate: ['memberUsernameUpdate', 'snowflake'],
		logsMessageDelete: ['messageDelete', 'snowflake'],
		logsMessageDeleteNsfw: ['messageDeleteNsfw', 'snowflake'],
		logsMessageUpdate: ['messageUpdate', 'snowflake'],
		logsMessageUpdateNsfw: ['messageUpdateNsfw', 'snowflake'],
		logsPrune: ['prune', 'snowflake'],
		logsReactionEmojiAdd: ['reactionEmojiAdd', 'snowflake'],
		logsReactionEmojiRemove: ['reactionEmojiRemove', 'snowflake'],
		logsReactionEmojiIncludeTwemoji: ['reactionEmojiIncludeTwemoji', 'value'],
		logsImage: ['image', 'snowflake'],
		logsRoleCreate: ['roleCreate', 'snowflake'],
		logsRoleUpdate: ['roleUpdate', 'snowflake'],
		logsRoleDelete: ['roleDelete', 'snowflake'],
		logsChannelCreate: ['channelCreate', 'snowflake'],
		logsChannelUpdate: ['channelUpdate', 'snowflake'],
		logsChannelDelete: ['channelDelete', 'snowflake'],
		logsEmojiCreate: ['emojiCreate', 'snowflake'],
		logsEmojiUpdate: ['emojiUpdate', 'snowflake'],
		logsEmojiDelete: ['emojiDelete', 'snowflake'],
		logsServerUpdate: ['serverUpdate', 'snowflake'],
		logsInvites: ['invites', 'snowflake'],
		logsThreads: ['threads', 'snowflake'],
		logsEvents: ['events', 'snowflake'],
		logsExpressions: ['expressions', 'snowflake'],
		logsIntegrations: ['integrations', 'snowflake'],
		logsBoosts: ['boosts', 'snowflake'],
		logsIgnoreAll: ['ignoreAll', 'snowflakes'],
		logsIgnoreMessages: ['ignoreMessages', 'snowflakes'],
		logsIgnoreReactions: ['ignoreReactions', 'snowflakes']
	}),
	...columns('GuildLogsOptions', {
		logsMessageUpdateStyle: ['messageUpdateStyle', 'value'],
		logsWebhooks: ['webhooks', 'value'],
		logsComponentsLayout: ['componentsLayout', 'value']
	}),
	...columns('GuildModeration', {
		moderationChannel: ['channelId', 'snowflake'],
		moderationTrackBans: ['trackBans', 'value'],
		moderationTrackTimeouts: ['trackTimeouts', 'value'],
		moderationTrackRoles: ['trackRoles', 'value'],
		moderationTrackKicks: ['trackKicks', 'value'],
		moderationConfirmRecentMinutes: ['confirmRecentMinutes', 'value'],
		moderationMuteTimeout: ['muteTimeout', 'value'],
		moderationDehoist: ['dehoist', 'value'],
		moderationLockdownChannels: ['lockdownChannels', 'snowflakes'],
		moderationDefaultWarnThresholds: ['defaultWarnThresholds', 'value'],
		messagesModerationDm: ['directMessage', 'value'],
		messagesModerationReasonDisplay: ['displayReason', 'value'],
		messagesModerationMessageDisplay: ['displayMessage', 'value'],
		messagesModeratorNameDisplay: ['displayModerator', 'value'],
		messagesResponseBan: ['responseBan', 'value'],
		messagesResponseUnban: ['responseUnban', 'value'],
		messagesResponseSoftban: ['responseSoftban', 'value'],
		messagesResponseKick: ['responseKick', 'value'],
		messagesResponseMute: ['responseMute', 'value'],
		messagesResponseUnmute: ['responseUnmute', 'value']
	}),
	...columns('GuildAppeals', {
		appealsEnabled: ['enabled', 'value'],
		appealsChannel: ['channelId', 'snowflake'],
		appealsBans: ['bans', 'value'],
		appealsMutes: ['mutes', 'value'],
		appealsWarnings: ['warnings', 'value'],
		appealsManagerRoles: ['managerRoles', 'snowflakes'],
		appealsPingRoles: ['pingRoles', 'snowflakes'],
		appealsAnonymous: ['anonymous', 'value'],
		appealsThread: ['thread', 'value'],
		appealsCooldownDays: ['cooldownDays', 'value'],
		appealsMaxActive: ['maxActive', 'value'],
		appealsBlockOnDenial: ['blockOnDenial', 'value']
	}),
	...columns('GuildPermissions', {
		permissionsUsers: ['users', 'value'],
		permissionsRoles: ['roles', 'value']
	}),
	...columns('GuildReports', {
		reportsChannel: ['channelId', 'snowflake'],
		reportsRole: ['roleId', 'snowflake'],
		reportsAnonymous: ['anonymous', 'value'],
		reportsNotify: ['notify', 'value'],
		reportsBlockedUsers: ['blockedUsers', 'snowflakes']
	}),
	...columns('GuildRoles', {
		rolesInitial: ['initial', 'snowflakes'],
		rolesInitialHumans: ['initialHumans', 'snowflakes'],
		rolesInitialRobots: ['initialRobots', 'snowflakes'],
		rolesAdmin: ['admin', 'snowflakes'],
		rolesModerator: ['moderator', 'snowflakes'],
		rolesMuted: ['muted', 'snowflake'],
		rolesPublic: ['public', 'snowflakes'],
		rolesRemoveInitial: ['removeInitial', 'value'],
		rolesUniqueRoleSets: ['uniqueRoleSets', 'value'],
		rolesRestrictedReaction: ['restrictedReaction', 'snowflake'],
		rolesRestrictedEmbed: ['restrictedEmbed', 'snowflake'],
		rolesRestrictedEmoji: ['restrictedEmoji', 'snowflake'],
		rolesRestrictedAttachment: ['restrictedAttachment', 'snowflake'],
		rolesRestrictedVoice: ['restrictedVoice', 'snowflake']
	})
};

type ColumnsMap = typeof Columns;

/**
 * A setting that is stored in a column of one of the {@link Tables}.
 */
export type StoredKey = keyof ColumnsMap;

/**
 * The settings stored in a column, typed from the column of the contract each one maps to.
 */
export type StoredGuildData = {
	-readonly [Key in StoredKey]: ColumnsMap[Key] extends Column<infer Table, infer Name, infer Kind>
		? Name extends keyof TableRow<Table>
			? SettingValue<TableRow<Table>[Name], Kind>
			: never
		: never;
};
