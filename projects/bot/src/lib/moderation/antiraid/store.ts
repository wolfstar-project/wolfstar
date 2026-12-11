import { broadcastShardMessage, onShardMessage } from '#lib/sharder/messages';
import { Collection } from '@discordjs/collection';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import { fetchTableSettings } from 'wolfstar-database';
import type { AntiRaidSettings } from 'wolfstar-database';

/**
 * How long the settings of a guild are kept, in milliseconds.
 *
 * @remarks The dashboard writes the settings in the database itself, so a change made there applies within this time, as
 * for the Anti-Nuke. Every join of a guild reads them, which is the reason they are cached at all.
 */
const AntiRaidConfigLifetime = 10_000;

interface CachedSettings {
	readonly settings: AntiRaidSettings;
	readonly expiresAt: number;
}

const cache = new Collection<Snowflake, CachedSettings>();
const queue = new Collection<Snowflake, Promise<AntiRaidSettings>>();
const versions = new Collection<Snowflake, number>();

/**
 * Reads the settings of the Anti-Raid of a guild, as the database had them {@linkcode AntiRaidConfigLifetime} ago at most.
 * They are read from their table alone, not from the cached settings of the guild.
 *
 * @param guildId - The guild.
 */
export function readAntiRaidSettings(guildId: Snowflake): Promise<AntiRaidSettings> {
	const cached = cache.get(guildId);
	if (cached !== undefined && cached.expiresAt > Date.now()) {
		return Promise.resolve(cached.settings);
	}

	const previous = queue.get(guildId);
	if (previous) {
		return previous;
	}

	const version = versions.get(guildId) ?? 0;
	const promise = fetchTableSettings(container.prisma.orm, 'GuildAntiRaid', guildId)
		.then((settings) => {
			if ((versions.get(guildId) ?? 0) === version) {
				cache.set(guildId, { settings, expiresAt: Date.now() + AntiRaidConfigLifetime });
			}
			return settings;
		})
		.finally(() => {
			if (queue.get(guildId) === promise) {
				queue.delete(guildId);
			}
		});
	queue.set(guildId, promise);
	return promise;
}

/**
 * Forgets the settings of the Anti-Raid of a guild in this process, so they are read again the next time.
 */
function deleteAntiRaidSettingsCached(guildId: Snowflake) {
	versions.set(guildId, (versions.get(guildId) ?? 0) + 1);
	cache.delete(guildId);
	// A query that is still running read the settings before the change:
	queue.delete(guildId);
}

// The settings are cached by every shard process, so a change in one of them makes the copies of the others stale:
onShardMessage('antiRaidUpdate', ({ guildId }) => deleteAntiRaidSettingsCached(guildId));
onShardMessage('settingsUpdate', ({ guildId }) => deleteAntiRaidSettingsCached(guildId));
onShardMessage('settingsInvalidateAll', () => {
	for (const guildId of new Set([...cache.keys(), ...queue.keys()])) {
		deleteAntiRaidSettingsCached(guildId);
	}
});

/**
 * Tells this process and the other shards that the bot changed the settings of the Anti-Raid of a guild.
 */
export function announceAntiRaidChange(guildId: Snowflake) {
	deleteAntiRaidSettingsCached(guildId);
	broadcastShardMessage({ type: 'antiRaidUpdate', guildId });
}
