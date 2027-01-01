import { describeVerificationError, describeVerificationRoleProblem, VerificationEventsRoot } from '#lib/verification/log';
import { getVerificationRoleProblem } from '#lib/verification/permissions';
import { verificationErr, verificationOk } from '#lib/verification/result';
import type { VerificationResult } from '#lib/verification/result';
import { hasSameVerificationRoles } from '#lib/verification/settings';
import { roleMention } from '@discordjs/formatters';
import { container } from '@wolfstar/http-framework';
import type { GuildMember } from '@wolfstar/plugin-gateway';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';
import type { Snowflake } from 'discord-api-types/v10';
import type { VerificationSettings } from 'wolfstar-database';

const Root = VerificationEventsRoot;

type RoleSettings = Pick<VerificationSettings, 'verificationPendingRole' | 'verificationVerifiedRole'>;

/**
 * Reads why the bot could not let a member in with some roles, before it changes any of them.
 *
 * @param roleIds - The roles it gives or takes.
 * @returns The reason, `null` when it can.
 */
export async function findAdmissionRoleProblem(
	t: TFunction<AnyNamespace>,
	guildId: Snowflake,
	settings: RoleSettings,
	roleIds: ReadonlyArray<Snowflake | null>
): Promise<string | null> {
	if (hasSameVerificationRoles(settings) && roleIds.includes(settings.verificationPendingRole)) {
		return t(`${Root}:errorSameRoles`);
	}

	for (const roleId of new Set(roleIds)) {
		if (roleId === null) {
			continue;
		}

		const problem = await getVerificationRoleProblem(guildId, roleId);
		if (problem !== null) {
			return t(`${Root}:errorRole`, { role: roleMention(roleId), reason: describeVerificationRoleProblem(t, problem) });
		}
	}
	return null;
}

/**
 * Lets a flagged member in with the roles: gives the verified one, then takes the pending one.
 *
 * @remarks The verified role goes first, and is taken back when the pending role cannot be taken: a member is never
 * left with neither role, which the time limit would read as let in by hand, nor with both.
 *
 * @returns Whether a role changed, or why the bot could not.
 */
export async function giveAdmissionRoles(
	t: TFunction<AnyNamespace>,
	member: GuildMember,
	settings: RoleSettings
): Promise<VerificationResult<boolean>> {
	const pending = settings.verificationPendingRole;
	const verified = settings.verificationVerifiedRole;
	const problem = await findAdmissionRoleProblem(t, member.guildId, settings, [pending, verified]);
	if (problem !== null) {
		return verificationErr('RoleNotManageable', problem);
	}

	const roleIds = member.roles.ids;
	const reason = t(`${Root}:verifiedRoleReason`);
	const givesVerified = verified !== null && !roleIds.includes(verified);
	if (givesVerified) {
		const refused = await captureRefusal(member.roles.add(verified, reason));
		if (refused !== null) {
			return verificationErr('Refused', describeVerificationError(t, 'Roles', refused.error));
		}
	}

	if (pending !== null && roleIds.includes(pending)) {
		const refused = await captureRefusal(member.roles.remove(pending, reason));
		if (refused !== null) {
			if (givesVerified) {
				await takeBackRole(member, verified, reason);
			}
			return verificationErr('Refused', describeVerificationError(t, 'Roles', refused.error));
		}
		return verificationOk(true);
	}

	return verificationOk(givesVerified);
}

/**
 * Takes back a role the bot just gave, since what came after it failed. A role that cannot be taken is only logged: what
 * failed is what the caller tells.
 */
export async function takeBackRole(member: GuildMember, roleId: Snowflake, reason: string) {
	const refused = await captureRefusal(member.roles.remove(roleId, reason));
	if (refused !== null) {
		container.logger.error(`[Verification] Could not take back the role ${roleId} of ${member.id}:`, refused.error);
	}
}

/**
 * Waits for a request and keeps what it threw, apart from a request that threw nothing.
 */
export async function captureRefusal(request: Promise<unknown>): Promise<{ readonly error: unknown } | null> {
	return request.then(
		() => null,
		(error: unknown) => ({ error })
	);
}
