import { ratelimit } from '#lib/api/utils';
import { getSelectableLanguages } from '#lib/structures/settings-menu/values';
import { seconds } from 'wolfstar-shared';
import { Route } from '@wolfstar/plugin-api';

/**
 * `GET /languages`: the languages the dashboard offers, the ones the settings menu offers in Discord: those that
 * translate more than `MinimumLanguageCoverage` of `en-US`. The dashboard adds the language a server already has.
 */
export class UserRoute extends Route {
	@ratelimit(seconds(2), 2)
	public run(_request: Route.Request, response: Route.Response) {
		return response.json(getSelectableLanguages(null));
	}
}
