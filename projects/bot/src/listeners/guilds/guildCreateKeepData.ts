import { getLogPrefix } from '#utils/functions';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { Guild } from '@wolfstar/plugin-gateway';
import { forgetGuildRemoval } from 'wolfstar-database';

/**
 * Keeps the data of a guild the bot is invited back to: its removal is forgotten, so the `guildCleanup` task no longer
 * deletes it.
 */
@RegisterAsDispatchListener('guildCreate')
export class UserListener extends EventGatewayListener<'guildCreate'> {
	public async run(guild: Guild) {
		const { logger, prisma } = this.container;
		try {
			if (await forgetGuildRemoval(prisma.orm, guild.id)) {
				logger.info(`[GuildCleanup] The bot is back in the guild ${guild.id}, its data stays`);
			}
		} catch (error) {
			// The task asks Discord before it deletes anything, so the data stays all the same:
			logger.error(`${getLogPrefix(this)} Could not forget the removal from ${guild.id}:`, error);
		}
	}
}
