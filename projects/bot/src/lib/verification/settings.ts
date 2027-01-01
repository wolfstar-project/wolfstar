import type { VerificationSettings } from 'wolfstar-database';

type RoleSettings = Pick<VerificationSettings, 'verificationPendingRole' | 'verificationVerifiedRole'>;

/**
 * Whether the pending and the verified roles are one role. The settings refuse it, but something else may have written
 * them so: the module then neither holds a flagged member nor lets one in with the roles.
 */
export function hasSameVerificationRoles(settings: RoleSettings): boolean {
	return settings.verificationPendingRole !== null && settings.verificationPendingRole === settings.verificationVerifiedRole;
}

/**
 * Why settings of the verification cannot be written together, checked on what they end up as: one role cannot be the
 * pending and the verified role, every member who waits would hold the role that lets them in.
 *
 * @param settings - The settings with the change applied.
 * @returns The key of the reason, `null` when they can be written.
 */
export function findVerificationSettingsConflict(settings: RoleSettings): 'serializers:verificationSameRoles' | null {
	return hasSameVerificationRoles(settings) ? 'serializers:verificationSameRoles' : null;
}
