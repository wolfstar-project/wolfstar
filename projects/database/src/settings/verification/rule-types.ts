import type { Snowflake } from 'discord-api-types/v10';
import type { Models } from '../../index.js';

/**
 * The case a rule of the verification opens on a member it matches, as the `VerificationHardAction` enum stores it.
 */
export type VerificationHardAction = NonNullable<Models.public_GuildVerificationRule['hardAction']>;

/**
 * The values of {@linkcode VerificationHardAction}, the mildest first.
 */
export const VerificationHardActions = ['Kick', 'Ban'] as const satisfies ReadonlyArray<VerificationHardAction>;

/**
 * What banned an account of the shared ban list, as the `JoinGuardSharedBanSource` enum stores it.
 */
export type JoinGuardSharedBanSource = Models.public_JoinGuardSharedBan['source'];

/**
 * The most rules a guild has.
 */
export const MaximumVerificationRules = 10;

/**
 * The longest name of a rule, and the longest text its `nameContains` condition looks for.
 */
export const MaximumVerificationRuleNameLength = 32;
export const MaximumVerificationNameContainsLength = 32;

/**
 * The longest direct message a guild writes for the members a rule stops or flags, and the longest reason of a kick the
 * dashboard asks for.
 */
export const MaximumVerificationDirectMessageLength = 500;
export const MaximumVerificationReasonLength = 500;

/**
 * A rule of the verification of a guild. Every condition it sets must match a member who joins, and then each action
 * it sets is taken.
 */
export interface VerificationRule {
	id: string;
	guildId: Snowflake;
	name: string;
	enabled: boolean;

	/** Matches an account created less than this many seconds ago. */
	accountAgeMax: number | null;
	/** Matches an account with no avatar of its own. */
	defaultAvatar: boolean;
	/** Matches an account whose name looks generated. */
	generatedName: boolean;
	/** Matches an account whose username or global name has this text, whatever its case and look-alike letters. */
	nameContains: string | null;
	/** Matches an app account that is not a verified bot. */
	unverifiedBot: boolean;

	/** Flags the member, who then passes the stages for the flagged ones too. */
	verify: boolean;
	roleId: Snowflake | null;
	directMessage: boolean;
	alertChannelId: Snowflake | null;
	hardAction: VerificationHardAction | null;

	/** When the rule was made, in milliseconds. */
	createdAt: number;
}
