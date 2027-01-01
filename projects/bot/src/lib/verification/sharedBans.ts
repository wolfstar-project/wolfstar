import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import { recordJoinGuardSharedBan } from 'wolfstar-database';
import type { JoinGuardSharedBanSource } from 'wolfstar-database';

/**
 * Records an account banned for raiding or scamming on the shared ban list, which the trust check of every guild reads.
 *
 * @remarks It never throws: the ban is made, and an account missing from the list only lets it pass the trust check of
 * another guild, which the failure logged here tells.
 *
 * @param data - Who was banned, where, by which case and by what.
 */
export async function recordSharedBan(data: { guildId: Snowflake; userId: Snowflake; caseId: number; source: JoinGuardSharedBanSource }) {
	try {
		await recordJoinGuardSharedBan(container.prisma, data);
	} catch (error) {
		container.logger.error(`[Verification] Could not record the ban of case ${data.caseId} of ${data.guildId} on the shared ban list:`, error);
	}
}
