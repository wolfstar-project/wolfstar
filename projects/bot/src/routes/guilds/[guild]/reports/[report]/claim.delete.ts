import type { ApiAuthRequest } from '#lib/api/Auth';
import { answerReportToolFailure, resolveReportTool } from '#lib/api/reports';
import { authenticated, ratelimit } from '#lib/api/utils';
import { releaseReportFor } from '#lib/moderation/reports/tools';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `DELETE /guilds/:guild/reports/:report/claim`: releases the claim of an open report, for the moderator who holds it
 * or a member who passes the administrator check (`403 { code: 'notClaimer', claimedBy }` for the others). A closed
 * report keeps its claim, as a record of who handled it: `409 { code: 'closed' }`.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const resolved = await resolveReportTool(request, response);
		if (resolved === null) {
			return;
		}

		const outcome = await releaseReportFor({ report: resolved.report, ...resolved.actor });
		return outcome.kind === 'done' ? response.status(HttpCodes.NoContent).end() : answerReportToolFailure(response, outcome.failure);
	}
}
