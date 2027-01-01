import { broadcastShardMessage, onShardMessage } from '#lib/sharder/messages';
import { withSharedLock } from '#utils/locks';
import { Collection } from '@discordjs/collection';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import { fetchTableSettings, fetchVerificationConfig, fetchVerificationRules } from 'wolfstar-database';
import type { VerificationConfig, VerificationRule, VerificationSettings } from 'wolfstar-database';

/**
 * What the verification of a guild is set up with: its settings, its rules, its stages and where its message is.
 */
export interface GuildVerificationConfig extends VerificationConfig {
	readonly settings: VerificationSettings;
	readonly rules: ReadonlyArray<VerificationRule>;
}

/**
 * How long the configuration of a guild is kept, in milliseconds. A write of the dashboard drops it at once through the
 * settings notification; this bounds what a lost notification leaves stale. The members of a raid join within seconds of
 * each other, and read it once.
 */
export const VerificationConfigLifetime = 10_000;

interface CachedConfig {
	readonly config: GuildVerificationConfig;
	readonly expiresAt: number;
}

const cache = new Collection<Snowflake, CachedConfig>();
const queue = new Collection<Snowflake, Promise<GuildVerificationConfig>>();
const versions = new Collection<Snowflake, number>();

/**
 * Reads what the verification of a guild is set up with from the database. What acts on a member a while after they
 * joined reads it so: a time limit or a role may have changed since.
 *
 * @param guildId - The guild.
 */
export async function fetchGuildVerificationConfig(guildId: Snowflake): Promise<GuildVerificationConfig> {
	const { orm } = container.prisma;
	const [settings, rules, config] = await Promise.all([
		fetchTableSettings(orm, 'GuildVerification', guildId),
		fetchVerificationRules(orm, guildId),
		fetchVerificationConfig(orm, guildId)
	]);
	return { ...config, settings, rules };
}

/**
 * Reads what the verification of a guild is set up with, as the database had it {@linkcode VerificationConfigLifetime}
 * ago at most. An editor reads it from the database itself, since it writes with the revision it read.
 *
 * @param guildId - The guild.
 */
export function readVerificationConfig(guildId: Snowflake): Promise<GuildVerificationConfig> {
	const cached = cache.get(guildId);
	if (cached !== undefined && cached.expiresAt > Date.now()) {
		return Promise.resolve(cached.config);
	}

	const previous = queue.get(guildId);
	if (previous) {
		return previous;
	}

	const version = versions.get(guildId) ?? 0;
	const promise = fetchGuildVerificationConfig(guildId)
		.then((config) => {
			if ((versions.get(guildId) ?? 0) === version) {
				cache.set(guildId, { config, expiresAt: Date.now() + VerificationConfigLifetime });
			}
			return config;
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
 * Forgets the configuration of the verification of a guild in this process, so it is read again the next time.
 */
export function deleteVerificationConfigCached(guildId: Snowflake) {
	versions.set(guildId, (versions.get(guildId) ?? 0) + 1);
	cache.delete(guildId);
	// A query that is still running read the configuration before the change:
	queue.delete(guildId);
}

// The configuration is cached by every shard process, so a change in one of them makes the copies of the others stale:
onShardMessage('verificationUpdate', ({ guildId }) => deleteVerificationConfigCached(guildId));
onShardMessage('settingsInvalidateAll', () => {
	for (const guildId of new Set([...cache.keys(), ...queue.keys()])) {
		deleteVerificationConfigCached(guildId);
	}
});

/**
 * Tells this process and the other shards that the bot changed the verification of a guild.
 */
export function announceVerificationChange(guildId: Snowflake) {
	deleteVerificationConfigCached(guildId);
	broadcastShardMessage({ type: 'verificationUpdate', guildId });
}

/**
 * Runs what changes where a member is in the verification of a guild (the join, a click, the page, a moderator, the
 * time limit, the leave) under the lock every process respects, so two of them never act on the same member at once.
 *
 * @remarks The lock is of the member and not of the guild: every change holds it across requests to Discord, and the
 * members of a raid would otherwise wait for each other, past the time a lock is waited for.
 *
 * @param guildId - The guild.
 * @param userId - The member.
 * @param callback - What reads the row of the member and changes it.
 */
export function withVerificationMemberLock<T>(guildId: Snowflake, userId: Snowflake, callback: () => Promise<T>): Promise<T> {
	return withSharedLock(`verification:${guildId}:${userId}`, callback);
}
