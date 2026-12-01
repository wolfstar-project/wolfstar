import { readSettings } from '#lib/database';
import type { GuildResolvable } from '@wolfstar/plugin-gateway';
import { isTimeFormat, type TimeFormat } from 'wolfstar-database';
import { DefaultTimeFormat } from './timestamps';

/**
 * Reads the `time-format` of a guild.
 *
 * @param guild - The guild.
 */
export async function readTimeFormat(guild: GuildResolvable): Promise<TimeFormat> {
	const { timeFormat } = await readSettings(guild);
	return isTimeFormat(timeFormat) ? timeFormat : DefaultTimeFormat;
}
