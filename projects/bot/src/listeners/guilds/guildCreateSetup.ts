import { offerGuildSetup } from '#lib/guild-setup/offer';
import { getLogPrefix } from '#utils/functions';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { Guild } from '@wolfstar/plugin-gateway';

/**
 * Offers the first setup to a server the bot joins, see `lib/guild-setup`.
 *
 * @remarks The guilds created while the shards connect are no joins, `offerGuildSetup` tells them apart by the time the
 * bot joined, so this does not wait for the client to be ready: with the broker on the workers run this listener, and
 * they never connect.
 */
@RegisterAsDispatchListener('guildCreate')
export class UserListener extends EventGatewayListener<'guildCreate'> {
	public async run(guild: Guild) {
		try {
			await offerGuildSetup(guild);
		} catch (error) {
			this.container.logger.error(`${getLogPrefix(this)} Could not offer the setup to ${guild.id}:`, error);
		}
	}
}
