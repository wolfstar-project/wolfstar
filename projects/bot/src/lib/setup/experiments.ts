import { envParseString } from '@wolfstar/env-utilities';
import { ExperimentClient } from '@wolfstar/experiments';
import { container } from '@wolfstar/http-framework';

/**
 * The id Ring knows this bot by: it scopes the experiments the bot reads (its own and the global ones) and maps the
 * token to the bot.
 */
const BotId = 'wolfstar';

const url = envParseString('RING_URL', '');
const token = envParseString('RING_TOKEN', '');

// Started by `loadAll()`. Without Ring there is no client, and no experiment is on for any server:
container.experiments =
	url && token
		? new ExperimentClient({
				url: new URL('/experiments/snapshot', url).href,
				token,
				botId: BotId,
				onError: (error) => container.logger.warn('[Experiments] The snapshot of Ring could not be read', error)
			})
		: null;

declare module '@sapphire/pieces' {
	interface Container {
		experiments: ExperimentClient | null;
	}
}
