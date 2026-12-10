import type { ApiAuthRequest } from '#lib/api/Auth';
import { parseCaseEditBody, resolveModeratedCase } from '#lib/api/cases';
import { authenticated, ratelimit } from '#lib/api/utils';
import { editCase, resolveCaseDuration } from '#lib/moderation/caseEdits';
import { fetchGuildT } from '#lib/moderation/common/util';
import { readTimeFormat } from '#utils/functions';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `PATCH /guilds/:guild/cases/:case`: edits the reason, the duration and the note of the moderators of a case, as
 * `/case edit` and the `Edit` button of the case menu do, so the moderation log and the task of the case follow and the
 * edit is in the history of the case. The body has what changes (`reason`, `duration`, `staffNote`, `notify`), and the
 * requester must be a moderator.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const moderated = await resolveModeratedCase(request, response);
		if (moderated === null) return;

		const { data, errors } = parseCaseEditBody(await request.readBodyJson().catch(() => null));
		if (errors) return response.status(HttpCodes.BadRequest).json(errors);

		const { entry, moderatorId } = moderated;
		const t = await fetchGuildT(entry.guild);

		let duration: number | null | undefined;
		try {
			duration = resolveCaseDuration(t, entry, data!.duration, await readTimeFormat(entry.guild.id));
		} catch (error) {
			if (typeof error !== 'string') throw error;
			return response.status(HttpCodes.BadRequest).json([`duration: ${error}`]);
		}

		const outcome = await editCase({
			entry,
			moderatorId,
			t,
			values: {
				...(data!.reason === undefined ? {} : { reason: data!.reason }),
				...(duration === undefined ? {} : { duration }),
				...(data!.staffNote === undefined ? {} : { staffNote: data!.staffNote })
			},
			notify: data!.notify
		});
		if (outcome === null) return response.error(HttpCodes.NotFound);

		return response.json({ changes: outcome.changes, warnings: outcome.warnings });
	}
}
