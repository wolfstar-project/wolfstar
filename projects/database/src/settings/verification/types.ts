import type { Snowflake } from 'discord-api-types/v10';
import type { Models } from '../../index.js';
import type { TableSettingKey } from '../storage.js';
import type { ReadonlyGuildData } from '../types.js';

/**
 * The settings of the verification of a guild, as `GuildData` has them.
 */
export type VerificationSettings = Pick<ReadonlyGuildData, TableSettingKey<'GuildVerification'>>;

/**
 * When a stage of the verification starts, as the `VerificationStageTrigger` enum stores it: when the member joins, or
 * when they complete Discord's own onboarding of the server.
 */
export type VerificationStageTrigger = Models.public_GuildVerificationStage['trigger'];

/**
 * What a member does to pass a stage, as the `VerificationChallenge` enum stores it.
 */
export type VerificationChallenge = Models.public_GuildVerificationStage['challenge'];

/**
 * What happens to a member who fails a stage, as the `VerificationFailureAction` enum stores it.
 */
export type VerificationFailureAction = Models.public_GuildVerificationStage['failureAction'];

/**
 * Who a stage is for, as the `VerificationStageAudience` enum stores it: everybody, or only the members a rule flagged.
 */
export type VerificationStageAudience = Models.public_GuildVerificationStage['audience'];

/**
 * Where a member is in the verification, as the `VerificationStatus` enum stores it.
 */
export type VerificationStatus = Models.public_VerificationMember['status'];

/**
 * What decided what became of a member, as the `VerificationResolution` enum stores it: a rule (a kick or a ban at
 * once), the stages they passed, the time limit or the attempts of one, or a moderator.
 */
export type VerificationResolution = NonNullable<Models.public_VerificationMember['resolution']>;

export const VerificationStageAudiences = ['Everyone', 'Flagged'] as const satisfies ReadonlyArray<VerificationStageAudience>;
export const VerificationStageTriggers = ['Join', 'NativeOnboarding'] as const satisfies ReadonlyArray<VerificationStageTrigger>;
export const VerificationChallenges = ['Button', 'Emoji', 'Question', 'Captcha', 'Trust'] as const satisfies ReadonlyArray<VerificationChallenge>;
export const VerificationFailureActions = ['None', 'Kick', 'Timeout'] as const satisfies ReadonlyArray<VerificationFailureAction>;

/**
 * The most stages a guild has, one of them `Trust` at most.
 */
export const MaximumVerificationStages = 6;

/**
 * The longest name of a stage. A name has one character at least, and is unique per guild whatever its case.
 */
export const MaximumVerificationStageNameLength = 32;

/**
 * The longest question of a `Question` stage, how many answers it takes at most and the longest of them.
 */
export const MaximumVerificationQuestionLength = 200;
export const MaximumVerificationAnswers = 5;
export const MaximumVerificationAnswerLength = 100;

/**
 * How many wrong answers a member has before they fail a stage.
 */
export const VerificationAttemptLimits = { minimum: 1, maximum: 5 } as const;

/**
 * The seconds a member has to pass a stage: `0` for no limit, else within these.
 */
export const VerificationTimeLimitLimits = { minimum: 60, maximum: 604_800 } as const;

/**
 * The seconds of the timeout of a `Timeout` failure: a minute to 28 days, Discord's longest.
 */
export const VerificationFailureTimeoutLimits = { minimum: 60, maximum: 2_419_200 } as const;

/**
 * The trust the page of a `Trust` stage measures, `0` (not trusted) to `3` (very trusted), and the lowest a guild asks
 * for to let a member pass.
 */
export const VerificationTrustLimits = { minimum: 0, maximum: 3 } as const;
export const VerificationMinimumTrustLimits = { minimum: 1, maximum: 3 } as const;

/**
 * Where the bot posted the message whose button starts the verification, which only the bot writes, and the revision of
 * the message and of the stages.
 */
export interface VerificationMessage {
	readonly channelId: Snowflake | null;
	readonly messageId: Snowflake | null;
	/** Grows by one on every change of the message or a stage; `0` when the guild has no row. */
	readonly revision: number;
}

/**
 * What an editor sets on a stage.
 */
export interface VerificationStageInput {
	readonly name: string;
	readonly enabled: boolean;
	readonly audience: VerificationStageAudience;
	readonly trigger: VerificationStageTrigger;
	readonly challenge: VerificationChallenge;
	/** `Question` only. */
	readonly question: string | null;
	/** `Question` only, compared whatever the case after trimming. */
	readonly answers: ReadonlyArray<string>;
	readonly maxAttempts: number;
	/** Seconds, `0` for none. */
	readonly timeLimit: number;
	/** Given when the member passes the stage. */
	readonly roleId: Snowflake | null;
	readonly failureAction: VerificationFailureAction;
	/** `Timeout` only, seconds. */
	readonly failureTimeout: number | null;
}

/**
 * A stage of a guild's verification.
 */
export interface VerificationStage extends VerificationStageInput {
	readonly id: string;
	readonly guildId: Snowflake;
	/** 0-based; the stages run in this order, then by ID. */
	readonly position: number;
	readonly createdAt: number;
}

/**
 * The stages and the message of a guild as one editor reads them: the stages go with the revision read before them.
 */
export interface VerificationConfig {
	readonly message: VerificationMessage;
	readonly stages: ReadonlyArray<VerificationStage>;
}

/**
 * Why a rule stopped a member, or flagged them, and what it saw of the account.
 */
export interface VerificationFlag {
	/** The rule, `null` once it is deleted, or for the raid mode, which is no rule of the guild. */
	readonly ruleId: string | null;
	readonly ruleName: string;
	/** When the account was made, in milliseconds. */
	readonly accountCreatedAt: number;
	readonly defaultAvatar: boolean;
	readonly generatedName: boolean;
}

/**
 * Where a member is in the verification of a guild in one stay, written by the bot only.
 */
export interface VerificationMember {
	readonly id: string;
	readonly guildId: Snowflake;
	readonly userId: Snowflake;
	readonly status: VerificationStatus;
	/** `null` while the member waits, and when they left. */
	readonly resolution: VerificationResolution | null;

	/** The stage they are on, or the last one they were on: `null` once it is deleted, or when there was none. */
	readonly stageId: string | null;
	/** The name of the stage when it started, kept for the log. */
	readonly stageName: string | null;
	/** The wrong answers they gave to the stage. */
	readonly attempts: number;
	/** In milliseconds; `null` while the stage did not start, which waits for Discord's onboarding or for the button. */
	readonly stageStartedAt: number | null;
	readonly expiresAt: number | null;
	/** The stages they passed in this stay. */
	readonly passedStages: ReadonlyArray<string>;

	/** Why a rule flagged or stopped them, `null` for a member no rule did. */
	readonly flag: VerificationFlag | null;

	/** What the page measured, when they passed a `Trust` stage. */
	readonly trust: number | null;
	readonly linkedAccounts: number;

	readonly moderatorId: Snowflake | null;
	readonly caseId: number | null;
	readonly createdAt: number;
	readonly resolvedAt: number | null;
}

/**
 * How many members of a guild a rule stopped or flagged, were verified and failed since a moment, and who waits now.
 */
export interface VerificationCounts {
	readonly stopped: number;
	readonly verified: number;
	readonly failed: number;
	readonly waiting: number;
}
