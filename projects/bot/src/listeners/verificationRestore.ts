import { isOwnGuild } from '#lib/database/settings/dashboard';
import {
	carryLegacyVerificationPasses,
	carryUncopiedVerificationMembers,
	removeRetiredVerificationJobs,
	restoreVerificationTimeLimits
} from '#lib/verification/timeLimits';
import { getLogPrefix } from '#utils/functions';
import { isGateway } from '#utils/worker';
import { EventGatewayListener, RegisterAsGatewayListener } from '@wolfstar/plugin-gateway';

/**
 * Gives the members who wait in the verification their time limit once the client is ready, and has the ones the bot of
 * before the merge held last wait in it: each process does it for the guilds it has. The first one also removes the jobs
 * of the Join Guard and the Onboarding, which the verification took the place of. A worker of the broker has no guild of its own, and does neither.
 */
@RegisterAsGatewayListener('clientReady', { once: true })
export class UserListener extends EventGatewayListener<'clientReady'> {
	public async run() {
		if (!isGateway()) {
			return;
		}

		const { logger, shard } = this.container;
		try {
			// What the bot of before did last comes first: a time limit must not run on a stage a member already passed.
			const carried = await carryUncopiedVerificationMembers(isOwnGuild);
			const passed = await carryLegacyVerificationPasses(isOwnGuild);
			logger.debug(`[Verification] ${carried} members the modules of before held wait, ${passed} keep what they passed there`);
			await restoreVerificationTimeLimits(isOwnGuild);
			if (!shard || shard.id === 0) {
				const removed = await removeRetiredVerificationJobs();
				logger.debug(`[Verification] Removed ${removed} jobs of the modules the verification took the place of`);
			}
		} catch (error) {
			logger.error(`${getLogPrefix(this)} Could not give the members who wait their time limit:`, error);
		}
	}
}
