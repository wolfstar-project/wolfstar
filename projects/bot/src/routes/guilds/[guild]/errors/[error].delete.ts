import { resolveManagedGuildId } from '#lib/api/automod';
import type { ApiAuthRequest } from '#lib/api/Auth';
import { authenticated, ratelimit } from '#lib/api/utils';
import { clearGuildErrors } from '#lib/guild-errors/store';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `DELETE /guilds/:guild/errors/:error`: removes one failure from the error log of a guild (204), once it was fixed. A
 * failure that happens again is logged again.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 5, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const id = request.params.error;
		if (!/^[\da-f]{16}$/.test(id)) {
			return response.error(HttpCodes.BadRequest);
		}

		const guildId = await resolveManagedGuildId(request, response);
		if (guildId === null) {
			return;
		}

		await clearGuildErrors(guildId, id);
		return response.status(HttpCodes.NoContent).end();
	}
}
