import { offerGuildSetup } from '#lib/guild-setup/offer';
import { getLogPrefix } from '#utils/functions';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { Guild } from '@wolfstar/plugin-gateway';

/**
 * Offers the first setup to a server the bot joins, see `lib/guild-setup`.
 */
@RegisterAsDispatchListener('guildCreate')
export class UserListener extends EventGatewayListener<'guildCreate'> {
	public async run(guild: Guild) {
		// Every guild is created once while the shards connect, those are not joins:
		if (!this.container.gatewayClient.isClientReady()) return;

		try {
			await offerGuildSetup(guild);
		} catch (error) {
			this.container.logger.error(`${getLogPrefix(this)} Could not offer the setup to ${guild.id}:`, error);
		}
	}
}
