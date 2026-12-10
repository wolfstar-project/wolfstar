import type { ApiAuthRequest } from '#lib/api/Auth';
import { parseCaseCloseBody, resolveModeratedCase } from '#lib/api/cases';
import { authenticated, ratelimit } from '#lib/api/utils';
import { closeCase } from '#lib/moderation/caseEdits';
import { fetchGuildT } from '#lib/moderation/common/util';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `POST /guilds/:guild/cases/:case/archive`: closes a case, as `/case archive` and the `Close` button of the case menu
 * do: the case stops counting and its history says who closed it and why. The body may give the `reason` and whether to
 * `notify` the user, and the requester must be a moderator.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const moderated = await resolveModeratedCase(request, response);
		if (moderated === null) return;

		// A body is optional here, so one that is empty or is not JSON is read as no reason:
		const body = await request.readBodyJson().catch(() => null);
		const { data, errors } = parseCaseCloseBody(body);
		if (errors) return response.status(HttpCodes.BadRequest).json(errors);

		const { entry, moderatorId } = moderated;
		const outcome = await closeCase({
			entry,
			moderatorId,
			t: await fetchGuildT(entry.guild),
			reason: data!.reason,
			notify: data!.notify
		});
		if (outcome === null) return response.error(HttpCodes.NotFound);

		return response.json({ changes: outcome.changes, warnings: outcome.warnings });
	}
}
