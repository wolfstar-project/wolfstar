import { hasGuildSettings } from '#lib/database';
import { addSetupCommand, removeSetupCommand } from '#lib/guild-setup/command';
import { EventGatewayListener, RegisterAsGatewayListener } from '@wolfstar/plugin-gateway';

/** Keeps the guild-only `/setup` command in sync for servers already connected when the bot starts. */
@RegisterAsGatewayListener('clientReady', { once: true })
export class UserListener extends EventGatewayListener<'clientReady'> {
	public async run() {
		const { gatewayClient, logger } = this.container;

		for (const guild of gatewayClient.guilds.cache.values()) {
			try {
				if (await hasGuildSettings(guild.id)) {
					await removeSetupCommand(guild.id);
				} else {
					await addSetupCommand(guild.id);
				}
			} catch (error) {
				logger.warn(`[Setup] Could not sync /setup for ${guild.id}:`, error);
			}
		}
	}
}
