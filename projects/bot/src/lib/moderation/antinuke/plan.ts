import type { AntiNukePolicy, AntiNukePunishment } from 'wolfstar-database';

/**
 * Why the bot cannot punish who crossed a threshold:
 * - `owner`: the owner of the server, whom nobody can act on;
 * - `gone`: they left the server already, and only a ban reaches them;
 * - `above`: a member whose highest role is not below the one of the bot;
 * - `missingPermission`: the bot lacks the permission the punishment needs;
 * - `unwatchedBot`: a bot, while `anti-nuke.watch-bots` is off.
 */
export type AntiNukeReachProblem = 'owner' | 'gone' | 'above' | 'missingPermission' | 'unwatchedBot';

/**
 * Who crossed a threshold, as the planner needs to know them.
 */
export interface AntiNukeExecutor {
	/**
	 * Whether they are an app, whose managed role cannot be taken.
	 */
	readonly bot: boolean;
	/**
	 * Why the bot cannot act on them at all, `null` when it can (each punishment may still need a permission it lacks,
	 * which `missingPermissions` tells).
	 */
	readonly problem: Exclude<AntiNukeReachProblem, 'missingPermission' | 'unwatchedBot'> | null;
	/**
	 * The punishments the bot lacks a permission for.
	 */
	readonly missingPermissions: readonly AntiNukePunishment[];
}

/**
 * What to do about who crossed a threshold:
 * - `Punish`: take the punishment;
 * - `Report`: make the incident without a punishment, saying why.
 */
export type AntiNukeResponse =
	| { readonly kind: 'Punish'; readonly punishment: AntiNukePunishment }
	| { readonly kind: 'Report'; readonly problem: AntiNukeReachProblem; readonly punishment: AntiNukePunishment };

/**
 * Whether a count of actions crosses the threshold of a policy. A disabled policy is never crossed.
 *
 * @param policy - The policy of the category.
 * @param count - How many actions of the category the executor made within its window, the last one included.
 */
export function isAntiNukeThresholdCrossed(policy: AntiNukePolicy, count: number): boolean {
	return policy.enabled && count >= policy.threshold;
}

/**
 * Works out what is done to who crossed the threshold of a policy. Nothing is asked of Discord here: who they are and
 * what the bot can do to them are read before.
 *
 * @remarks A bot is only punished while `anti-nuke.watch-bots` is on (`watched`), since a ticket or a temporary voice
 * channel bot makes channels all day. Its roles are managed by Discord and cannot be taken, nor does a timeout stop
 * an app, so it is kicked where the policy takes its roles or times it out.
 *
 * @param policy - The policy whose threshold was crossed.
 * @param executor - Who crossed it.
 * @param watched - Whether the bots are watched (`anti-nuke.watch-bots`).
 */
export function planAntiNukeResponse(policy: AntiNukePolicy, executor: AntiNukeExecutor, watched: boolean): AntiNukeResponse {
	const punishment = executor.bot && (policy.punishment === 'StripRoles' || policy.punishment === 'Timeout') ? 'Kick' : policy.punishment;

	if (executor.bot && !watched) return { kind: 'Report', problem: 'unwatchedBot', punishment };
	// Who left can still be banned, by their ID:
	if (executor.problem === 'gone' && punishment === 'Ban') {
		return executor.missingPermissions.includes('Ban')
			? { kind: 'Report', problem: 'missingPermission', punishment }
			: { kind: 'Punish', punishment };
	}
	if (executor.problem !== null) return { kind: 'Report', problem: executor.problem, punishment };
	if (executor.missingPermissions.includes(punishment)) return { kind: 'Report', problem: 'missingPermission', punishment };
	return { kind: 'Punish', punishment };
}
