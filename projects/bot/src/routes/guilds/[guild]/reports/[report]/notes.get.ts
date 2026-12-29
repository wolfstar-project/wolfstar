import type { ApiAuthRequest } from '#lib/api/Auth';
import { resolveReportTool, serializeReportNote } from '#lib/api/reports';
import { authenticated, ratelimit } from '#lib/api/utils';
import { seconds } from 'wolfstar-shared';
import { container } from '@wolfstar/http-framework';
import { Route } from '@wolfstar/plugin-api';
import { fetchReportNotes } from 'wolfstar-database';

/**
 * `GET /guilds/:guild/reports/:report/notes`: the notes the moderators wrote on a report, oldest first, as
 * `{ notes: [{ id, reportId, authorId, content, createdAt }] }`. Only the moderators read them.
 */
export class UserRoute extends Route {
	@authenticated()
	@ratelimit(seconds(1), 4, true)
	public async run(request: ApiAuthRequest, response: Route.Response) {
		const resolved = await resolveReportTool(request, response);
		if (resolved === null) {
			return;
		}

		const { report } = resolved;
		const notes = await fetchReportNotes(container.prisma.orm, report.guildId, report.id);
		return response.json({ notes: notes.map((note) => serializeReportNote(note)) });
	}
}
