import { canHoldFlaggedMembers } from '#lib/verification/flow';
import { hasSameVerificationRoles } from '#lib/verification/settings';
import type { VerificationRule, VerificationSettings, VerificationStage } from 'wolfstar-database';

/**
 * Whether the website's `/verify` page serves the `Captcha` challenge: it does since wolfstar.rocks checks it with
 * Turnstile and asks the bot to pass the member (`VerificationRequest`).
 */
export const VerificationCaptchaAvailable = true;

/**
 * What keeps a stage from working. The dashboard shows the same, with the same names.
 */
export type VerificationStageBlocker =
	| 'NoCommunity'
	| 'NativeOnboardingOff'
	| 'NoMessage'
	| 'OldMessage'
	| 'RoleMissing'
	| 'RoleManaged'
	| 'RoleTooHigh'
	| 'MissingManageRoles'
	| 'MissingKickMembers'
	| 'MissingModerateMembers'
	| 'CaptchaUnavailable';

/**
 * What the verification message of a guild is, when it is still there:
 * - `None`: it is not posted, or it was deleted.
 * - `Link`: it is the one of the old Join Guard, which only links to the website.
 * - `Button`: it has the button every stage starts from.
 */
export type VerificationMessageState = 'None' | 'Link' | 'Button';

/**
 * A role of the guild, as the checks read it.
 */
export interface VerificationRoleInfo {
	readonly managed: boolean;
	/** Whether it is below the bot's highest role, a tie broken by the ID as Discord does. */
	readonly belowBot: boolean;
}

/**
 * What the readiness of the stages of a guild is checked against, read from Discord when it is shown.
 */
export interface VerificationReadinessContext {
	/** Whether the guild has the `COMMUNITY` feature. */
	readonly community: boolean;
	/** Whether Discord's onboarding of the guild is on (`GET /guilds/:id/onboarding`). */
	readonly nativeOnboardingEnabled: boolean;
	readonly message: VerificationMessageState;
	readonly roles: ReadonlyMap<string, VerificationRoleInfo>;
	readonly permissions: { readonly manageRoles: boolean; readonly kickMembers: boolean; readonly moderateMembers: boolean };
	readonly captchaAvailable: boolean;
}

/**
 * Why a role cannot be the one a stage gives, `null` when it can.
 */
export function getVerificationStageRoleProblem(
	roleId: string,
	roles: ReadonlyMap<string, VerificationRoleInfo>
): Extract<VerificationStageBlocker, `Role${string}`> | null {
	const role = roles.get(roleId);
	if (role === undefined) {
		return 'RoleMissing';
	}
	if (role.managed) {
		return 'RoleManaged';
	}
	return role.belowBot ? null : 'RoleTooHigh';
}

/**
 * Lists what keeps a stage from working, none when it is ready.
 */
export function getVerificationStageBlockers(stage: VerificationStage, context: VerificationReadinessContext): Array<VerificationStageBlocker> {
	const blockers: Array<VerificationStageBlocker> = [];
	if (stage.trigger === 'NativeOnboarding') {
		if (!context.community) {
			blockers.push('NoCommunity');
		}
		if (!context.nativeOnboardingEnabled) {
			blockers.push('NativeOnboardingOff');
		}
	}

	if (context.message === 'None') {
		blockers.push('NoMessage');
	}
	// The website serves the `Trust` and the `Captcha` stages, so a message that only links there is enough for them:
	else if (context.message === 'Link' && stage.challenge !== 'Trust' && stage.challenge !== 'Captcha') {
		blockers.push('OldMessage');
	}

	if (stage.roleId !== null) {
		const problem = getVerificationStageRoleProblem(stage.roleId, context.roles);
		if (problem !== null) {
			blockers.push(problem);
		}
		if (!context.permissions.manageRoles) {
			blockers.push('MissingManageRoles');
		}
	}

	if (stage.failureAction === 'Kick' && !context.permissions.kickMembers) {
		blockers.push('MissingKickMembers');
	}
	if (stage.failureAction === 'Timeout' && !context.permissions.moderateMembers) {
		blockers.push('MissingModerateMembers');
	}
	if (stage.challenge === 'Captcha' && !context.captchaAvailable) {
		blockers.push('CaptchaUnavailable');
	}
	return blockers;
}

/**
 * What keeps the module from holding the members its rules flag. The dashboard shows the same, with the same names.
 */
export type VerificationModuleBlocker = 'NoFlaggedStage' | 'SameRoles' | 'PendingRole' | 'VerifiedRole';

/**
 * Lists what keeps the module from holding the members its rules flag, none when nothing does, or when no rule flags.
 */
export function getVerificationModuleBlockers(
	config: {
		readonly settings: Pick<VerificationSettings, 'verificationPendingRole' | 'verificationVerifiedRole'>;
		readonly rules: ReadonlyArray<Pick<VerificationRule, 'enabled' | 'verify'>>;
		readonly stages: ReadonlyArray<VerificationStage>;
	},
	context: Pick<VerificationReadinessContext, 'roles' | 'permissions'>
): Array<VerificationModuleBlocker> {
	if (!config.rules.some((rule) => rule.enabled && rule.verify)) {
		return [];
	}

	const { verificationPendingRole: pending, verificationVerifiedRole: verified } = config.settings;
	const cannotManage = (roleId: string | null) =>
		roleId !== null && (!context.permissions.manageRoles || getVerificationStageRoleProblem(roleId, context.roles) !== null);

	const blockers: Array<VerificationModuleBlocker> = [];
	if (!canHoldFlaggedMembers(config.stages)) {
		blockers.push('NoFlaggedStage');
	}
	if (hasSameVerificationRoles(config.settings)) {
		blockers.push('SameRoles');
	}
	if (cannotManage(pending)) {
		blockers.push('PendingRole');
	}
	if (cannotManage(verified)) {
		blockers.push('VerifiedRole');
	}
	return blockers;
}
