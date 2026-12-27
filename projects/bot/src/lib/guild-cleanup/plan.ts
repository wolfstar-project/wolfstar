import type { Snowflake } from 'discord-api-types/v10';
import type { GuildRemoval } from 'wolfstar-database';
import { Time } from 'wolfstar-shared';

// Adapted from `src/tasks/guildCleanup.ts` of Skyra (https://github.com/skyra-project/skyra), Copyright 2019 Skyra
// Project, licensed under the Apache License, Version 2.0. Changed for the gateway, the tasks and the database of WolfStar.

/**
 * How long the data of a guild is kept after the bot was removed from it.
 */
export const GuildDataRetention = 30 * Time.Day;

/**
 * How many guilds can be due at once without a confirmation. More than these may mean that something is wrong, such as
 * a bot that runs on the database of another one.
 */
export const UnconfirmedGuildLimit = 100;

/**
 * The variable that confirms the removals that were recorded before a date, when more than
 * {@linkcode UnconfirmedGuildLimit} are due.
 */
export const GuildCleanupConfirmationKey = 'GUILD_CLEANUP_CONFIRM_RECORDED_BEFORE';

/**
 * What the database and Discord say about the guilds, read at the start of a run.
 */
export interface GuildCleanupState {
	/**
	 * The recorded removals, the oldest first.
	 */
	readonly removals: ReadonlyArray<GuildRemoval>;
	/**
	 * The guilds the database holds data of.
	 */
	readonly storedGuildIds: ReadonlyArray<Snowflake>;
	/**
	 * The guilds the bot is in.
	 */
	readonly presentGuildIds: ReadonlySet<Snowflake>;
}

export interface GuildCleanupPlan {
	/**
	 * The guilds with a recorded removal the bot is in again.
	 */
	readonly returned: ReadonlyArray<Snowflake>;
	/**
	 * The guilds the bot is no longer in whose removal nobody saw. Their time starts now.
	 */
	readonly missed: ReadonlyArray<Snowflake>;
	/**
	 * The removals whose data was kept for {@linkcode GuildDataRetention}.
	 */
	readonly due: ReadonlyArray<GuildRemoval>;
}

/**
 * Works out what a run of the cleanup does.
 */
export function planGuildCleanup({ removals, storedGuildIds, presentGuildIds }: GuildCleanupState, now: number): GuildCleanupPlan {
	const recorded = new Set(removals.map((removal) => removal.guildId));
	const before = now - GuildDataRetention;
	return {
		returned: removals.filter((removal) => presentGuildIds.has(removal.guildId)).map((removal) => removal.guildId),
		missed: storedGuildIds.filter((guildId) => !recorded.has(guildId) && !presentGuildIds.has(guildId)),
		due: removals.filter((removal) => removal.removedAt < before && !presentGuildIds.has(removal.guildId))
	};
}

/**
 * Reads the date before which the recorded removals are confirmed.
 *
 * @param value - The value of {@linkcode GuildCleanupConfirmationKey}.
 * @returns The date in milliseconds, `null` when the variable is not set.
 * @throws When it is no date, or one of the last 30 days: that would confirm removals nobody has looked at yet.
 */
export function parseConfirmedBefore(value: string | undefined, now: number): number | null {
	if (!value) {
		return null;
	}

	const date = Date.parse(value);
	if (date <= now - GuildDataRetention) {
		return date;
	}
	throw new Error(`No guild was deleted: ${GuildCleanupConfirmationKey} must be a date at least 30 days old, it is "${value}".`);
}

/**
 * Refuses a run in which more than {@linkcode UnconfirmedGuildLimit} guilds are due and nobody confirmed them.
 *
 * @throws With the date to set {@linkcode GuildCleanupConfirmationKey} to.
 */
export function assertConfirmed(due: ReadonlyArray<GuildRemoval>, confirmedBefore: number | null): void {
	const unconfirmed = due.filter((removal) => confirmedBefore === null || removal.removedAt >= confirmedBefore);
	if (unconfirmed.length <= UnconfirmedGuildLimit) {
		return;
	}

	const dates = unconfirmed.map((removal) => removal.removedAt);
	const first = Math.min(...dates);
	const last = Math.max(...dates);
	throw new Error(
		`No guild was deleted: ${unconfirmed.length} are due at once, over the limit of ${UnconfirmedGuildLimit}. ` +
			`They were recorded as removed from ${new Date(first).toISOString()} to ${new Date(last).toISOString()}. ` +
			`If this is expected, set ${GuildCleanupConfirmationKey} to ${new Date(last + 1).toISOString()}.`
	);
}
