import type { TableSettingKey } from '../storage.js';
import type { ReadonlyGuildData } from '../types.js';

/**
 * The settings of the Anti-Raid of a guild, as `GuildData` has them.
 */
export type AntiRaidSettings = Pick<ReadonlyGuildData, TableSettingKey<'GuildAntiRaid'>>;

/**
 * The limits of the settings a guild can set: how many members (`threshold`), within how many seconds (`window`), and for
 * how many seconds the raid mode lasts (`duration`). The block of invites and direct messages of Discord lasts a day at
 * most, and so does the raid mode.
 */
export const AntiRaidThresholdLimits = { minimum: 3, maximum: 200 } as const;
export const AntiRaidWindowLimits = { minimum: 5, maximum: 600 } as const;
export const AntiRaidDurationLimits = { minimum: 60, maximum: 86_400 } as const;

/**
 * The slowmode raid mode sets, in seconds: `0` sets none, and Discord allows six hours at most.
 */
export const AntiRaidSlowmodeLimits = { minimum: 0, maximum: 21_600 } as const;
