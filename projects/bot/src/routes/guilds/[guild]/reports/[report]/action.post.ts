import type { ApiAuthRequest } from '#lib/api/Auth';
import { answerReportReview, parseReportActionBody, resolveModeratedReport } from '#lib/api/reports';
import { authenticated, ratelimit } from '#lib/api/utils';
import { fetchGuildTranslator } from '#lib/moderation/reports/submit';
import { takeReportAction } from '#lib/moderation/reports/review';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `POST /guilds/:guild/reports/:report/action`: takes an action on the reported member and closes the report, as the
 * `Take Action` button of the report does. The body gives the `action` (`warn`, `timeout`, `mute`, `kick`, `softban`,
 * `ban` or `note`), and may give the `duration`, the `reason` (the reason of the report when it is left out), the
 * `staffNote`, whether to `notify` the member and whether to `deleteMessage`, the reported one.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const moderated = await resolveModeratedReport(request, response);
		if (moderated === null) {
			return;
		}

		const body = await request.readBodyJson().catch(() => null);
		const { data, errors } = parseReportActionBody(body);
		if (errors) {
			return response.status(HttpCodes.BadRequest).json(errors);
		}

		const { report, moderatorId } = moderated;
		const outcome = await takeReportAction({
			report,
			moderatorId,
			verb: data.action,
			duration: data.duration,
			reason: data.reason.length === 0 ? report.reason : data.reason,
			staffNote: data.staffNote,
			notify: data.notify,
			deleteMessage: data.deleteMessage,
			t: await fetchGuildTranslator(report.guildId)
		});

		return answerReportReview(report, outcome, response);
	}
}
