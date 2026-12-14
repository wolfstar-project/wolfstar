import { resolveManagedGuildId } from '#lib/api/automod';
import type { ApiAuthRequest } from '#lib/api/Auth';
import { authenticated, ratelimit } from '#lib/api/utils';
import { clearGuildErrors } from '#lib/guild-errors/store';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `DELETE /guilds/:guild/errors`: empties the error log of a guild (204). A failure that happens again is logged again.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(5), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const guildId = await resolveManagedGuildId(request, response);
		if (guildId === null) {
			return;
		}

		await clearGuildErrors(guildId);
		return response.status(HttpCodes.NoContent).end();
	}
}
