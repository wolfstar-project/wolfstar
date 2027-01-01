import { broadcastShardMessage, onShardMessage } from '#lib/sharder/messages';
import { Collection } from '@discordjs/collection';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import {
	DefaultAntiNukePolicies,
	fetchAntiNukePolicies,
	fetchTableSettings,
	type AntiNukeCategory,
	type AntiNukePolicy,
	type AntiNukeSettings
} from 'wolfstar-database';

/**
 * What the Anti-Nuke of a guild is set up with: its settings and the policies it set.
 */
export interface AntiNukeConfig {
	readonly settings: AntiNukeSettings;
	readonly policies: readonly AntiNukePolicy[];
}

/**
 * How long the configuration of a guild is kept, in milliseconds.
 *
 * @remarks The dashboard writes the settings and the policies in the database itself, so a change made there applies
 * within this time, as for the verification. The actions of a nuke come within seconds of each other, and read it once.
 */
export const AntiNukeConfigLifetime = 10_000;

interface CachedConfig {
	readonly config: AntiNukeConfig;
	readonly expiresAt: number;
}

const cache = new Collection<Snowflake, CachedConfig>();
const queue = new Collection<Snowflake, Promise<AntiNukeConfig>>();
const versions = new Collection<Snowflake, number>();

/**
 * Reads what the Anti-Nuke of a guild is set up with, as the database had it {@linkcode AntiNukeConfigLifetime} ago at
 * most. The settings are read from their table alone, not from the cached settings of the guild.
 *
 * @param guildId - The guild.
 */
export function readAntiNukeConfig(guildId: Snowflake): Promise<AntiNukeConfig> {
	const cached = cache.get(guildId);
	if (cached !== undefined && cached.expiresAt > Date.now()) return Promise.resolve(cached.config);

	const previous = queue.get(guildId);
	if (previous) return previous;

	const version = versions.get(guildId) ?? 0;
	const { orm } = container.prisma;
	const promise = Promise.all([fetchTableSettings(orm, 'GuildAntiNuke', guildId), fetchAntiNukePolicies(orm, guildId)])
		.then(([settings, policies]) => {
			const config: AntiNukeConfig = { settings, policies };
			if ((versions.get(guildId) ?? 0) === version) cache.set(guildId, { config, expiresAt: Date.now() + AntiNukeConfigLifetime });
			return config;
		})
		.finally(() => {
			if (queue.get(guildId) === promise) queue.delete(guildId);
		});
	queue.set(guildId, promise);
	return promise;
}

/**
 * The policy a guild holds a category to: the one it set, else the default.
 *
 * @param policies - The policies the guild set.
 * @param category - The category.
 */
export function resolveAntiNukePolicy(policies: readonly AntiNukePolicy[], category: AntiNukeCategory): AntiNukePolicy {
	return policies.find((policy) => policy.category === category) ?? DefaultAntiNukePolicies[category];
}

/**
 * Forgets the configuration of the Anti-Nuke of a guild in this process, so it is read again the next time.
 */
export function deleteAntiNukeConfigCached(guildId: Snowflake) {
	versions.set(guildId, (versions.get(guildId) ?? 0) + 1);
	cache.delete(guildId);
	// A query that is still running read the configuration before the change:
	queue.delete(guildId);
}

// The configuration is cached by every shard process, so a change in one of them makes the copies of the others stale:
onShardMessage('antiNukeUpdate', ({ guildId }) => deleteAntiNukeConfigCached(guildId));
onShardMessage('settingsUpdate', ({ guildId }) => deleteAntiNukeConfigCached(guildId));
onShardMessage('settingsInvalidateAll', () => {
	for (const guildId of new Set([...cache.keys(), ...queue.keys()])) deleteAntiNukeConfigCached(guildId);
});

/**
 * Tells this process and the other shards that the bot changed the settings or the policies of the Anti-Nuke of a guild.
 */
export function announceAntiNukeChange(guildId: Snowflake) {
	deleteAntiNukeConfigCached(guildId);
	broadcastShardMessage({ type: 'antiNukeUpdate', guildId });
}
