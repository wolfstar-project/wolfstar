import { resolveManagedGuildId } from '#lib/api/automod';
import type { ApiAuthRequest } from '#lib/api/Auth';
import { authenticated, ratelimit } from '#lib/api/utils';
import { fetchGuildErrors } from '#lib/guild-errors/store';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `GET /guilds/:guild/errors`: the error log of a guild, what the bot failed to do there in the last 7 days, the latest
 * first. Each entry says what failed (`source`), why (`cause`, which tells how to fix it), in which channel, how many
 * times and when. `total` is the count the sidebar of the dashboard shows.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(5), 5, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const guildId = await resolveManagedGuildId(request, response);
		if (guildId === null) {
			return;
		}

		const entries = await fetchGuildErrors(guildId);
		return response.status(HttpCodes.OK).json({
			entries: entries.map((entry) => ({
				...entry,
				firstAt: new Date(entry.firstAt).toISOString(),
				lastAt: new Date(entry.lastAt).toISOString()
			})),
			total: entries.length
		});
	}
}
