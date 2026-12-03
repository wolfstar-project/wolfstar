import { sayGoodbye } from '#lib/guild-setup/goodbye';
import { getLogPrefix } from '#utils/functions';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { Guild } from '@wolfstar/plugin-gateway';
import type { GatewayGuildDeleteDispatchData } from 'discord-api-types/v10';

/**
 * Says goodbye to the owner of a server that removed the bot, and asks why, see `lib/guild-setup/goodbye.ts`.
 *
 * @remarks A server that only went unavailable (an outage) is no removal. The server is read from the cache, as it was
 * before Discord sent the removal: one the cache did not hold has no owner to write to.
 */
@RegisterAsDispatchListener('guildDelete')
export class UserListener extends EventGatewayListener<'guildDelete'> {
	public async run(guild: Guild | null, data: GatewayGuildDeleteDispatchData) {
		if (data.unavailable || guild === null) return;

		try {
			await sayGoodbye(guild);
		} catch (error) {
			this.container.logger.error(`${getLogPrefix(this)} Could not say goodbye to ${data.id}:`, error);
		}
	}
}
