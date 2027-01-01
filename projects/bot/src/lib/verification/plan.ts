import type { Snowflake } from 'discord-api-types/v10';
import type { VerificationRule } from 'wolfstar-database';

/**
 * What stops a member, from the strongest: a ban, a kick, the stages for the flagged members, or nothing. It carries the
 * rule that decided it, which the queue of the dashboard and the reason of the case name.
 */
export type VerificationStop =
	| { readonly kind: 'Ban'; readonly rule: VerificationRule }
	| { readonly kind: 'Kick'; readonly rule: VerificationRule }
	| { readonly kind: 'Verify'; readonly rule: VerificationRule }
	| { readonly kind: 'None' };

/**
 * An alert to the moderators, in the channel of one or more rules.
 */
export interface VerificationAlert {
	readonly channelId: Snowflake;
	readonly rules: ReadonlyArray<string>;
}

/**
 * What the rules do to a member, combined once from every rule they match.
 */
export interface VerificationPlan {
	/** The rules the member matched, oldest first. */
	readonly rules: ReadonlyArray<VerificationRule>;
	readonly stop: VerificationStop;
	/** The roles to give, none when the member is removed. */
	readonly roles: ReadonlyArray<Snowflake>;
	readonly alerts: ReadonlyArray<VerificationAlert>;
	/** Whether the member gets the one direct message of the module. */
	readonly directMessage: boolean;
	/** A rule flags the member, but the guild has no stage that could hold them: they were not stopped. */
	readonly noFlaggedStage: boolean;
}

/**
 * What the guild can do with a member a rule flags.
 */
export interface VerificationPlanOptions {
	/** Whether the guild tells in a direct message who it stops (`verification.direct-message`). */
	readonly directMessage: boolean;
	/** Whether a flagged member can be held: the module is on, and an enabled stage is for the flagged members. */
	readonly canHold: boolean;
}

/**
 * Combines the actions of the rules a member matched.
 *
 * @remarks
 *
 * - A ban beats a kick, which beats the flag: a member who is removed is not also held, and is given no role. The first
 *   rule (the oldest) with the strongest stop decides it.
 * - A flagged member is only held when a stage is there to hold them.
 * - The roles and the alerts are of every rule: a role is given once, and a channel gets one alert naming its rules.
 * - The member gets one direct message: when a rule asks for it, or when they are stopped and the guild tells who it
 *   stops.
 *
 * @param rules - The rules the member matched.
 * @param options - What the guild can do with a flagged member.
 */
export function planVerificationActions(rules: ReadonlyArray<VerificationRule>, options: VerificationPlanOptions): VerificationPlan {
	const ban = rules.find((rule) => rule.hardAction === 'Ban');
	const kick = rules.find((rule) => rule.hardAction === 'Kick');
	const flag = rules.find((rule) => rule.verify);

	const stop: VerificationStop = ban
		? { kind: 'Ban', rule: ban }
		: kick
			? { kind: 'Kick', rule: kick }
			: flag && options.canHold
				? { kind: 'Verify', rule: flag }
				: { kind: 'None' };
	const removed = stop.kind === 'Ban' || stop.kind === 'Kick';

	const alerts = new Map<Snowflake, Array<string>>();
	for (const rule of rules) {
		if (rule.alertChannelId === null) {
			continue;
		}
		alerts.set(rule.alertChannelId, [...(alerts.get(rule.alertChannelId) ?? []), rule.name]);
	}

	return {
		rules,
		stop,
		roles: removed ? [] : [...new Set(rules.flatMap((rule) => (rule.roleId === null ? [] : [rule.roleId])))],
		alerts: [...alerts].map(([channelId, names]) => ({ channelId, rules: names })),
		directMessage: rules.some((rule) => rule.directMessage) || (stop.kind !== 'None' && options.directMessage),
		noFlaggedStage: flag !== undefined && !options.canHold && !removed
	};
}
