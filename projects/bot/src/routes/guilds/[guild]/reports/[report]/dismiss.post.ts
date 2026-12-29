import type { ApiAuthRequest } from '#lib/api/Auth';
import { answerReportReview, parseReportDismissBody, resolveModeratedReport } from '#lib/api/reports';
import { authenticated, ratelimit } from '#lib/api/utils';
import { fetchGuildTranslator } from '#lib/moderation/reports/submit';
import { dismissReport } from '#lib/moderation/reports/review';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `POST /guilds/:guild/reports/:report/dismiss`: closes a report with no action, as the `Dismiss` button of the report
 * does. The body may ask to `deleteMessage`, the reported one, and to `blockReporter` from reporting again.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const moderated = await resolveModeratedReport(request, response);
		if (moderated === null) {
			return;
		}

		// A body is optional here, so one that is empty or is not JSON is read as no option:
		const body = await request.readBodyJson().catch(() => null);
		const { data, errors } = parseReportDismissBody(body);
		if (errors) {
			return response.status(HttpCodes.BadRequest).json(errors);
		}

		const { report, moderatorId } = moderated;
		const outcome = await dismissReport({
			report,
			moderatorId,
			deleteMessage: data.deleteMessage,
			blockReporter: data.blockReporter,
			t: await fetchGuildTranslator(report.guildId)
		});

		return answerReportReview(report, outcome, response);
	}
}
