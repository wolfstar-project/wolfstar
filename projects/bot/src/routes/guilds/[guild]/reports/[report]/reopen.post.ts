import type { ApiAuthRequest } from '#lib/api/Auth';
import { answerReportToolFailure, resolveReportTool, serializeReportTracking } from '#lib/api/reports';
import { authenticated, ratelimit } from '#lib/api/utils';
import { reopenReportFor } from '#lib/moderation/reports/tools';
import { seconds } from 'wolfstar-shared';
import { Route } from '@wolfstar/plugin-api';

/**
 * `POST /guilds/:guild/reports/:report/reopen`: opens a dismissed report again, as the `Reopen` item of its menu does,
 * and gives its message its buttons back. An actioned report has a case, which this would not undo, so any other status
 * is answered `409 { code: 'notDismissed' }`. Answers `{ id, status, claimedBy, claimedAt, reopenedBy, reopenedAt }`.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const resolved = await resolveReportTool(request, response);
		if (resolved === null) {
			return;
		}

		const outcome = await reopenReportFor({ report: resolved.report, moderatorId: resolved.actor.moderatorId });
		return outcome.kind === 'done' ? response.json(serializeReportTracking(outcome.value)) : answerReportToolFailure(response, outcome.failure);
	}
}
