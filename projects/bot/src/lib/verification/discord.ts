import { readVerificationMessageState } from '#lib/verification/message';
import { VerificationCaptchaAvailable } from '#lib/verification/readiness';
import type { VerificationReadinessContext, VerificationRoleInfo } from '#lib/verification/readiness';
import { container } from '@wolfstar/http-framework';
import { GuildFeature, PermissionFlagsBits } from 'discord-api-types/v10';
import type { Snowflake } from 'discord-api-types/v10';
import type { VerificationMessage } from 'wolfstar-database';

/**
 * Reads from Discord what the readiness of the stages of a guild is checked against.
 *
 * @remarks The guild is read from the API and not from the cache: the cache keeps the features a guild had when the
 * gateway sent it, and a server that turned Community on since would still read as one that has not.
 *
 * @param guildId - The guild.
 * @param message - Where its verification message is.
 */
export async function fetchVerificationReadinessContext(guildId: Snowflake, message: VerificationMessage): Promise<VerificationReadinessContext> {
	const { gatewayClient } = container;
	const me = await gatewayClient.members.fetchMe(guildId);
	const [guild, nativeOnboardingEnabled, messageState, roles, permissions, highest] = await Promise.all([
		gatewayClient.api.guilds.get(guildId),
		fetchNativeOnboardingEnabled(guildId),
		readVerificationMessageState(message),
		gatewayClient.roles.fetchAll(guildId),
		me.fetchPermissions(),
		me.roles.fetchHighest()
	]);

	const roleInfo = new Map<string, VerificationRoleInfo>(
		roles
			// `@everyone` is no role a stage can give:
			.filter((role) => role.id !== guildId)
			.map((role) => [role.id, { managed: role.managed, belowBot: highest !== null && highest.comparePositionTo(role) > 0 }])
	);

	return {
		community: guild.features.includes(GuildFeature.Community),
		nativeOnboardingEnabled,
		message: messageState,
		roles: roleInfo,
		permissions: {
			manageRoles: permissions.has(PermissionFlagsBits.ManageRoles),
			kickMembers: permissions.has(PermissionFlagsBits.KickMembers),
			moderateMembers: permissions.has(PermissionFlagsBits.ModerateMembers)
		},
		captchaAvailable: VerificationCaptchaAvailable
	};
}

/**
 * Whether Discord's own onboarding of a guild is on. A guild that cannot have it (no Community) answers with an error,
 * which reads as off.
 */
async function fetchNativeOnboardingEnabled(guildId: Snowflake): Promise<boolean> {
	try {
		return (await container.gatewayClient.api.guilds.getOnboarding(guildId)).enabled;
	} catch (error) {
		container.logger.debug(`[Verification] Could not read Discord's onboarding of ${guildId}, it reads as off:`, error);
		return false;
	}
}
