import { time, TimestampStyles } from '@discordjs/formatters';
import { isTimeFormat, type TimeFormat } from 'wolfstar-database';

/**
 * The format of the dates and times a guild has until it chooses another.
 */
export const DefaultTimeFormat = 'ShortDateTime' as const satisfies TimeFormat;

/**
 * Writes a date or a time the way a guild wants it, as a Discord timestamp: whoever reads it sees it in their own
 * language and time zone.
 *
 * @remarks Only the date or time of something that happened is written with it. A relative time (`in 3 days`) is what
 * the bot shows when something is about to come, and stays relative.
 *
 * @param timestamp - The date, or the seconds since the epoch.
 * @param format - The `time-format` of the guild. A value that is not one of the formats, which only a write that skipped
 * the checks leaves in the database, is the default one.
 */
export function formatGuildTimestamp(timestamp: Date | number, format: string = DefaultTimeFormat) {
	const style = TimestampStyles[isTimeFormat(format) ? format : DefaultTimeFormat];
	// The two calls look the same but are two overloads of `time`, which does not take the union:
	return typeof timestamp === 'number' ? time(timestamp, style) : time(timestamp, style);
}
