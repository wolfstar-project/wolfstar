import type { Translator } from '#lib/structures/commands/utils';
import { fetchVerificationReadinessContext } from '#lib/verification/discord';
import type { VerificationPanelContext } from '#lib/verification/panel';
import { fetchGuildVerificationConfig } from '#lib/verification/store';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import { countVerificationMembers } from 'wolfstar-database';
import { days } from 'wolfstar-shared';

/**
 * What the panel shows, read anew: the verification from the database, its readiness from Discord, and the counts of the
 * last seven days.
 */
export type LoadedVerificationPanel = Omit<VerificationPanelContext, 'notice'>;

/**
 * Reads what the panel of a guild shows.
 *
 * @param guildId - The guild.
 * @param ownerId - The administrator who opened the panel.
 * @param t - The function to translate with, in their language.
 */
export async function loadVerificationPanel(guildId: Snowflake, ownerId: Snowflake, t: Translator): Promise<LoadedVerificationPanel> {
	const config = await fetchGuildVerificationConfig(guildId);
	const [readiness, counts] = await Promise.all([
		fetchVerificationReadinessContext(guildId, config.message),
		countVerificationMembers(container.prisma.orm, guildId, Date.now() - days(7))
	]);
	return { t, guildId, ownerId, config, readiness, counts };
}
