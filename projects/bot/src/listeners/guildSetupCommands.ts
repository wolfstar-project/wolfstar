import { hasGuildSettings } from '#lib/database';
import { addSetupCommand, removeSetupCommand } from '#lib/guild-setup/command';
import { isIterableCache } from '@wolfstar/plugin-cache';
import { EventGatewayListener, RegisterAsGatewayListener } from '@wolfstar/plugin-gateway';

/** Keeps the guild-only `/setup` command in sync for servers already connected when the bot starts. */
@RegisterAsGatewayListener('clientReady', { once: true })
export class UserListener extends EventGatewayListener<'clientReady'> {
	public async run() {
		const { gatewayClient, logger } = this.container;

		// The guilds are in the cache of the gateway, whose keys are their IDs:
		const store = gatewayClient.cache?.guilds;
		if (!store || !isIterableCache(store)) return;

		let guildIds: string[];
		try {
			guildIds = await store.keys();
		} catch (error) {
			logger.warn('[Setup] Could not list the servers to sync /setup:', error);
			return;
		}

		for (const guildId of guildIds) {
			try {
				if (await hasGuildSettings(guildId)) {
					await removeSetupCommand(guildId);
				} else {
					await addSetupCommand(guildId);
				}
			} catch (error) {
				logger.warn(`[Setup] Could not sync /setup for ${guildId}:`, error);
			}
		}
	}
}
