import { hasGuildSettings } from '#lib/database';
import { addSetupCommand, removeSetupCommand } from '#lib/guild-setup/command';
import { isIterableCache } from '@wolfstar/plugin-cache';
import { EventGatewayListener, RegisterAsGatewayListener } from '@wolfstar/plugin-gateway';

/** Keeps the guild-only `/setup` command in sync for servers already connected when the bot starts. */
@RegisterAsGatewayListener('clientReady', { once: true })
export class UserListener extends EventGatewayListener<'clientReady'> {
	public async run() {
		const { gatewayClient, logger } = this.container;
		const store = gatewayClient.cache?.guilds;
		if (store === undefined || !isIterableCache(store)) return;

		let guildIds: string[];
		try {
			guildIds = await store.keys();
		} catch (error) {
			logger.error('[Setup] Could not list guilds for command sync:', error);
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
