import type { ApiAuthRequest } from '#lib/api/Auth';
import { resolveModeratedCase } from '#lib/api/cases';
import { authenticated, ratelimit } from '#lib/api/utils';
import { getModeration } from '#utils/functions';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `DELETE /guilds/:guild/cases/:case`: deletes a case with its task, its stored data and its history, as `/case delete`
 * does. The requester must be a moderator. A deleted case cannot be brought back.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const moderated = await resolveModeratedCase(request, response);
		if (moderated === null) return;

		await (await getModeration(moderated.entry.guild.id)).delete(moderated.entry);
		return response.status(HttpCodes.NoContent).end();
	}
}
