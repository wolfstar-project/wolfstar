import { fetchGuildT } from '#lib/moderation/common';
import { Events } from '#lib/types/Enums';
import type { VerificationSignals } from '#lib/verification/conditions';
import type { VerificationFailureReason } from '#lib/verification/flow';
import type { VerificationRoleProblem } from '#lib/verification/permissions';
import { Colors } from '#utils/constants';
import { createLogMessage, readTimeFormat } from '#utils/functions';
import type { LogMessageOptions } from '#utils/functions';
import { channelMention, roleMention, time, TimestampStyles, userMention } from '@discordjs/formatters';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import type { Guild } from '@wolfstar/plugin-gateway';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';
import type { Snowflake } from 'discord-api-types/v10';
import type { VerificationMember } from 'wolfstar-database';

export const VerificationEventsRoot = 'events/verification';
const Root = VerificationEventsRoot;

/**
 * What became of a member a rule matched when they joined. `Held` is a flagged member, who waits on a stage.
 */
export type VerificationOutcome =
	| { readonly kind: 'Banned'; readonly caseId: number }
	| { readonly kind: 'Kicked'; readonly caseId: number }
	| { readonly kind: 'Held'; readonly stage: string; readonly expiresAt: number | null }
	| { readonly kind: 'None' };

/**
 * What was done to a member who failed a stage.
 */
export type VerificationFailureOutcome =
	| { readonly kind: 'None' }
	| { readonly kind: 'Kicked'; readonly caseId: number }
	| { readonly kind: 'TimedOut'; readonly caseId: number }
	| { readonly kind: 'Refused'; readonly action: 'Kick' | 'Timeout'; readonly error: string };

/**
 * What the page of a `Trust` stage measured of a member.
 */
export type VerificationMeasure = Pick<VerificationMember, 'linkedAccounts'> & { readonly trust: number };

/**
 * What a log of the verification tells: a member a rule matched when they joined, a stage they passed or failed, then
 * what became of them.
 */
export type VerificationLogEntry =
	| {
			readonly kind: 'Matched';
			readonly rules: ReadonlyArray<string>;
			readonly signals: VerificationSignals;
			readonly outcome: VerificationOutcome;
			readonly noFlaggedStage: boolean;
			readonly roles: ReadonlyArray<Snowflake>;
			readonly alerts: ReadonlyArray<Snowflake>;
			readonly directMessage: 'Sent' | 'Undelivered' | 'None';
			readonly errors: ReadonlyArray<string>;
	  }
	| { readonly kind: 'StagePassed'; readonly stage: string; readonly roleId: Snowflake | null; readonly measure: VerificationMeasure | null }
	/** The member answered right, but Discord refused the role, so the stage is not passed yet. */
	| { readonly kind: 'StageRoleRefused'; readonly stage: string; readonly roleId: Snowflake; readonly error: string }
	| {
			readonly kind: 'StageFailed';
			readonly stage: string;
			readonly reason: VerificationFailureReason;
			readonly outcome: VerificationFailureOutcome;
	  }
	| { readonly kind: 'VerifiedByModerator'; readonly moderatorId: Snowflake }
	| { readonly kind: 'VerifiedByHand' }
	| { readonly kind: 'KickedByModerator'; readonly moderatorId: Snowflake; readonly caseId: number }
	| { readonly kind: 'Left' }
	/** The member has no stage left, but the bot could not let them in. */
	| { readonly kind: 'NotLetIn'; readonly error: string };

/**
 * Builds a log of the verification, for the channel of `verification.log-channel`.
 *
 * @param t - The function to translate with, in the language of the guild.
 * @param user - Who the log is about.
 * @param entry - What it tells.
 * @param timeFormat - The `time-format` of the guild.
 */
export function renderVerificationLog(
	t: TFunction<AnyNamespace>,
	user: LogMessageOptions['author'],
	entry: VerificationLogEntry,
	timeFormat?: string
) {
	const mention = `${userMention(user.id)} (${user.id})`;
	return createLogMessage({
		color: getLogColor(entry),
		author: user,
		content: getLogLines(t, mention, entry).join('\n'),
		footer: t(`${Root}:logFooter`),
		timeFormat
	});
}

function getLogLines(t: TFunction<AnyNamespace>, user: string, entry: VerificationLogEntry): Array<string> {
	switch (entry.kind) {
		case 'Matched':
			return [
				t(`${Root}:logMatched`, { user, rules: entry.rules }),
				renderVerificationSignals(t, entry.signals),
				...renderOutcome(t, entry),
				...entry.errors.map((error) => t(`${Root}:logError`, { error }))
			];
		case 'StagePassed':
			return [
				t(`${Root}:logPassed`, { user, stage: entry.stage }),
				...(entry.measure === null ? [] : [t(`${Root}:logMeasure`, { trust: entry.measure.trust, count: entry.measure.linkedAccounts })]),
				...(entry.roleId === null ? [] : [t(`${Root}:logRoleGiven`, { role: roleMention(entry.roleId) })])
			];
		case 'StageRoleRefused':
			return [t(`${Root}:logRoleRefused`, { user, stage: entry.stage, role: roleMention(entry.roleId), error: entry.error })];
		case 'StageFailed':
			return [
				t(entry.reason === 'Attempts' ? `${Root}:logFailedAttempts` : `${Root}:logFailedTimeLimit`, { user, stage: entry.stage }),
				renderFailureOutcome(t, entry.outcome)
			];
		case 'VerifiedByModerator':
			return [t(`${Root}:logVerifiedModerator`, { user, moderator: userMention(entry.moderatorId) })];
		case 'VerifiedByHand':
			return [t(`${Root}:logVerifiedByHand`, { user })];
		case 'KickedByModerator':
			return [t(`${Root}:logKickedByModerator`, { user, moderator: userMention(entry.moderatorId), caseId: entry.caseId })];
		case 'Left':
			return [t(`${Root}:logLeft`, { user })];
		case 'NotLetIn':
			return [t(`${Root}:logNotLetIn`, { user }), t(`${Root}:logError`, { error: entry.error })];
	}
}

function renderOutcome(t: TFunction<AnyNamespace>, entry: Extract<VerificationLogEntry, { kind: 'Matched' }>): Array<string> {
	const lines: Array<string> = [];
	const { outcome } = entry;
	switch (outcome.kind) {
		case 'Banned':
			lines.push(t(`${Root}:logBanned`, { caseId: outcome.caseId }));
			break;
		case 'Kicked':
			lines.push(t(`${Root}:logKicked`, { caseId: outcome.caseId }));
			break;
		case 'Held':
			lines.push(
				outcome.expiresAt === null
					? t(`${Root}:logHeldNoLimit`, { stage: outcome.stage })
					: t(`${Root}:logHeld`, {
							stage: outcome.stage,
							expires: time(Math.round(outcome.expiresAt / 1000), TimestampStyles.RelativeTime)
						})
			);
			break;
		case 'None':
			lines.push(t(`${Root}:logNotStopped`));
			break;
	}

	if (entry.noFlaggedStage) {
		lines.push(t(`${Root}:logNoFlaggedStage`));
	}
	if (entry.roles.length > 0) {
		lines.push(t(`${Root}:logRoles`, { roles: entry.roles.map((role) => roleMention(role)) }));
	}
	if (entry.alerts.length > 0) {
		lines.push(t(`${Root}:logAlerted`, { channels: entry.alerts.map((channel) => channelMention(channel)) }));
	}
	if (entry.directMessage === 'Sent') {
		lines.push(t(`${Root}:logDirectMessageSent`));
	} else if (entry.directMessage === 'Undelivered') {
		lines.push(t(`${Root}:logDirectMessageUndelivered`));
	}
	return lines;
}

function renderFailureOutcome(t: TFunction<AnyNamespace>, outcome: VerificationFailureOutcome): string {
	switch (outcome.kind) {
		case 'None':
			return t(`${Root}:logOutcomeNone`);
		case 'Kicked':
			return t(`${Root}:logOutcomeKicked`, { caseId: outcome.caseId });
		case 'TimedOut':
			return t(`${Root}:logOutcomeTimedOut`, { caseId: outcome.caseId });
		case 'Refused':
			return t(`${Root}:logOutcomeRefused`, { action: t(`${Root}:failure${outcome.action}`), error: outcome.error });
	}
}

function getLogColor(entry: VerificationLogEntry): number {
	switch (entry.kind) {
		case 'Matched':
			if (entry.outcome.kind === 'Banned' || entry.outcome.kind === 'Kicked') {
				return Colors.Red;
			}
			return entry.outcome.kind === 'Held' ? Colors.Amber : Colors.Yellow;
		case 'StagePassed':
		case 'VerifiedByModerator':
		case 'VerifiedByHand':
			return Colors.Green;
		case 'StageFailed':
			return entry.outcome.kind === 'Refused' ? Colors.Amber : Colors.Red;
		case 'KickedByModerator':
			return Colors.Red;
		case 'Left':
			return Colors.Grey;
		case 'StageRoleRefused':
		case 'NotLetIn':
			return Colors.Amber;
	}
}

/**
 * Describes what the rules saw of a member, for the log and the alerts.
 */
export function renderVerificationSignals(t: TFunction<AnyNamespace>, signals: VerificationSignals): string {
	const details = [
		signals.defaultAvatar ? t(`${Root}:logSignalDefaultAvatar`) : '',
		signals.generatedName ? t(`${Root}:logSignalGeneratedName`) : '',
		signals.unverifiedBot ? t(`${Root}:logSignalUnverifiedBot`) : ''
	].join('');
	return t(`${Root}:logSignals`, { created: time(Math.round(signals.accountCreatedAt / 1000), TimestampStyles.RelativeTime), details });
}

/**
 * Sends a log of the verification to the channel of `verification.log-channel`, when the guild has one. The channel is
 * forgotten when it is gone, as the other logs do.
 *
 * @param guild - The guild.
 * @param logChannelId - The channel of the logs of the verification.
 * @param user - Who the log is about.
 * @param entry - What it tells.
 */
export function sendVerificationLog(guild: Guild, logChannelId: Snowflake | null, user: LogMessageOptions['author'], entry: VerificationLogEntry) {
	if (logChannelId === null) {
		return;
	}

	container.client.emit(Events.GuildMessageLog, guild, logChannelId, 'verificationLogChannel', async () =>
		renderVerificationLog(await fetchGuildT(guild), user, entry, await readTimeFormat(guild))
	);
}

/**
 * What the bot tried to do, as its errors name it.
 */
export type VerificationErrorAction = 'Ban' | 'Kick' | 'Hold' | 'Roles' | 'Schedule' | 'Record';

/**
 * Describes an action Discord refused or that failed, for the log: Discord's reason is what the moderators can fix,
 * anything else is logged and only said to have failed.
 *
 * @param t - The function to translate with, in the language of the guild.
 * @param action - What the bot tried to do.
 * @param error - What it threw.
 */
export function describeVerificationError(t: TFunction<AnyNamespace>, action: VerificationErrorAction, error: unknown): string {
	const name = t(`${Root}:action${action}`);
	if (error instanceof DiscordAPIError) {
		return t(`${Root}:errorRefused`, { action: name, error: error.message });
	}

	container.logger.error(`[Verification] Could not ${action.toLowerCase()}:`, error);
	return t(`${Root}:errorFailed`, { action: name });
}

/**
 * The reason Discord gave for refusing something, for a line of the log that names the action already. Anything else is
 * logged, and only said to have gone wrong.
 */
export function getVerificationErrorReason(t: TFunction<AnyNamespace>, error: unknown): string {
	if (error instanceof DiscordAPIError) {
		return error.message;
	}

	container.logger.error('[Verification] Something went wrong on a stage:', error);
	return t(`${Root}:errorUnknown`);
}

/**
 * Describes the permissions the bot is missing for an action, for the log.
 */
export function describeVerificationMissingPermissions(t: TFunction<AnyNamespace>, action: VerificationErrorAction, missing: ReadonlyArray<string>) {
	return t(`${Root}:errorMissingPermissions`, { action: t(`${Root}:action${action}`), missing });
}

/**
 * Describes why the bot cannot give or take a role, for the log.
 */
export function describeVerificationRoleProblem(t: TFunction<AnyNamespace>, problem: VerificationRoleProblem) {
	switch (problem) {
		case 'unknown':
			return t(`${Root}:roleProblemUnknown`);
		case 'everyone':
			return t(`${Root}:roleProblemEveryone`);
		case 'managed':
			return t(`${Root}:roleProblemManaged`);
		case 'missingPermission':
			return t(`${Root}:roleProblemMissingPermission`);
		case 'above':
			return t(`${Root}:roleProblemAbove`);
	}
}
