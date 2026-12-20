import type { ApiAuthRequest } from '#lib/api/Auth';
import { answerReportToolFailure, resolveReportTool } from '#lib/api/reports';
import { authenticated, ratelimit } from '#lib/api/utils';
import { removeReportNote } from '#lib/moderation/reports/tools';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `DELETE /guilds/:guild/reports/:report/notes/:note`: deletes a note of a report, for who wrote it or a member who
 * passes the administrator check (`403 { code: 'notAuthor' }` for the others, `404 { code: 'noteNotFound' }` for a note
 * that is not one of the report).
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const resolved = await resolveReportTool(request, response);
		if (resolved === null) {
			return;
		}

		const outcome = await removeReportNote({ report: resolved.report, noteId: request.params.note ?? '', ...resolved.actor });
		return outcome.kind === 'done' ? response.status(HttpCodes.NoContent).end() : answerReportToolFailure(response, outcome.failure);
	}
}
