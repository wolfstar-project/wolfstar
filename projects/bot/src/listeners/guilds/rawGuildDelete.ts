import { deleteSettingsCached } from '#lib/database';
import { getLogPrefix } from '#utils/functions';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { Guild } from '@wolfstar/plugin-gateway';
import type { GatewayGuildDeleteDispatchData } from 'discord-api-types/v10';
import { recordGuildRemoval } from 'wolfstar-database';

/**
 * Drops the settings of a guild the bot was removed from, and records when, so the `guildCleanup` task deletes its data
 * 30 days later. An outage of Discord (`unavailable`) is no removal.
 */
@RegisterAsDispatchListener('guildDelete')
export class UserListener extends EventGatewayListener<'guildDelete'> {
	public async run(_guild: Guild | null, data: GatewayGuildDeleteDispatchData) {
		if (data.unavailable) return;

		deleteSettingsCached(data.id);

		try {
			await recordGuildRemoval(this.container.prisma.orm, data.id);
		} catch (error) {
			// The next run of the task finds the removal out, and its 30 days start there:
			this.container.logger.error(`${getLogPrefix(this)} Could not record the removal from ${data.id}:`, error);
		}
	}
}
