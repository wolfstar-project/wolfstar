import type { ApiAuthRequest } from '#lib/api/Auth';
import { answerInvalidReportBody, answerReportToolFailure, parseReportClaimBody, resolveReportTool, serializeReportTracking } from '#lib/api/reports';
import { authenticated, ratelimit } from '#lib/api/utils';
import { claimReportFor } from '#lib/moderation/reports/tools';
import { seconds } from 'wolfstar-shared';
import { Route } from '@wolfstar/plugin-api';

/**
 * `POST /guilds/:guild/reports/:report/claim`: claims an open report for the member, as the `Claim` button of the report
 * does. A report another moderator holds is answered `409 { code: 'claimed', claimedBy }`, unless the body confirms the
 * take over by naming who it takes the claim from, `{ takeOverFrom: '<userId>' }`: a claim that changed hands meanwhile
 * is answered `409 { code: 'changed' }`. Answers the claim, `{ id, status, claimedBy, claimedAt, reopenedBy, reopenedAt }`.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const resolved = await resolveReportTool(request, response);
		if (resolved === null) {
			return;
		}

		// A body is optional here, so one that is empty or is not JSON is read as no option:
		const body = await request.readBodyJson().catch(() => null);
		const { data, errors } = parseReportClaimBody(body);
		if (errors) {
			return answerInvalidReportBody(response, errors);
		}

		const outcome = await claimReportFor({ report: resolved.report, moderatorId: resolved.actor.moderatorId, takeOverFrom: data.takeOverFrom });
		return outcome.kind === 'done' ? response.json(serializeReportTracking(outcome.value)) : answerReportToolFailure(response, outcome.failure);
	}
}
