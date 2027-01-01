export const enum Events {
	AnalyticsSync = 'analyticsSync',
	Error = 'error',
	PreMessageParsed = 'preMessageParsed',
	ArgumentError = 'argumentError',
	CoreSettingsDelete = 'coreSettingsDelete',
	CoreSettingsUpdate = 'coreSettingsUpdate',
	/**
	 * The dashboard wrote settings of a guild this process handles, `(guildId, keys)`: the keys it changed.
	 */
	DashboardSettingsUpdate = 'dashboardSettingsUpdate',
	Disconnect = 'disconnect',
	EventError = 'eventError',
	GuildBanAdd = 'guildBanAdd',
	GuildBanRemove = 'guildBanRemove',
	GuildCreate = 'guildCreate',
	GuildDelete = 'guildDelete',
	GuildMemberUpdate = 'guildMemberUpdate',
	GuildMessageDelete = 'guildMessageDelete',
	GuildMessageLog = 'guildMessageLog',
	GuildMessageUpdate = 'guildMessageUpdate',
	GuildUserMessage = 'guildUserMessage',
	GuildUserMessageSocialPointsAddUser = 'guildUserMessageSocialPointsAddUser',
	GuildUserMessageSocialPointsAddMember = 'guildUserMessageSocialPointsAddMember',
	GuildUserMessageSocialPointsAddMemberReward = 'guildUserMessageSocialPointsAddMemberReward',
	MessageCreate = 'messageCreate',
	MessageDelete = 'messageDelete',
	MessageDeleteBulk = 'messageDeleteBulk',
	MessageUpdate = 'messageUpdate',
	ModerationEntryAdd = 'moderationEntryAdd',
	/**
	 * A write of the bot switched the verification of a guild on or off, `(guildId, previous, next)`. The dashboard's writes
	 * are told by {@linkcode Events.DashboardSettingsUpdate} instead.
	 */
	VerificationSwitch = 'verificationSwitch',
	ModerationEntryEdit = 'moderationEntryEdit',
	NotMutedMemberAdd = 'notMutedMemberAdd',
	Raw = 'raw',
	RawMemberAdd = 'rawMemberAdd',
	RawMemberRemove = 'rawMemberRemove',
	RawMessageCreate = 'rawMessageCreate',
	RawReactionAdd = 'rawReactionAdd',
	RawReactionRemove = 'rawReactionRemove',
	ReactionBlocked = 'reactionBlocked',
	Reconnecting = 'reconnecting',
	ResourceAnalyticsSync = 'resourceAnalyticsSync',
	SettingsUpdate = 'settingsUpdate',
	TaskError = 'taskError',
	UnhandledRejection = 'unhandledRejection',
	UserMessage = 'userMessage'
}

export const enum PermissionLevels {
	Everyone = 0,
	Moderator = 5,
	Administrator = 6,
	ServerOwner = 7,
	BotOwner = 10
}

export const enum Schedules {
	Poststats = 'poststats',
	SyncResourceAnalytics = 'syncResourceAnalytics',
	Reminder = 'reminder'
}
