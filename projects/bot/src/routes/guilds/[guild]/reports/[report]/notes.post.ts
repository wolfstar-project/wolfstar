import type { ApiAuthRequest } from '#lib/api/Auth';
import { answerInvalidReportBody, answerReportToolFailure, parseReportNoteBody, resolveReportTool, serializeReportNote } from '#lib/api/reports';
import { authenticated, ratelimit } from '#lib/api/utils';
import { addReportNote } from '#lib/moderation/reports/tools';
import { seconds } from 'wolfstar-shared';
import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * `POST /guilds/:guild/reports/:report/notes`: writes a note on a report, open or closed, as the `Add note` item of its
 * menu does. The body is `{ content }`, 1000 characters at most. Answers `201` with the note; a report that holds 50
 * notes already is answered `409 { code: 'tooManyNotes' }`.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 2, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const resolved = await resolveReportTool(request, response);
		if (resolved === null) {
			return;
		}

		const body = await request.readBodyJson().catch(() => null);
		const { data, errors } = parseReportNoteBody(body);
		if (errors) {
			return answerInvalidReportBody(response, errors);
		}

		const outcome = await addReportNote({ report: resolved.report, authorId: resolved.actor.moderatorId, content: data.content });
		return outcome.kind === 'done'
			? response.status(HttpCodes.Created).json(serializeReportNote(outcome.value))
			: answerReportToolFailure(response, outcome.failure);
	}
}
