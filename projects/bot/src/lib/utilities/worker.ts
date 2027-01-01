import { envParseBoolean, envParseString } from '@wolfstar/env-utilities';

const readMode = () => envParseString('BOT_MODE', 'gateway');

/**
 * Whether this process is the gateway: the one that connects to Discord, runs the scheduled tasks and serves the API.
 * There is exactly one, or one manager and its shards.
 */
export const isGateway = () => readMode() === 'gateway';

/**
 * Whether this process is a worker: it never connects to Discord, it replays the dispatches the gateway process
 * forwards onto the broker's stream (see `BROKER_ENABLED`) on a client sharing its Redis cache.
 */
export const isWorker = () => readMode() === 'worker';

/**
 * Whether this process only answers the interactions, as the build for Cloudflare Workers does (`src/cloudflare.ts`): it
 * shares the Redis and the database of the gateway, which does everything else.
 */
export const isInteractionsServer = () => readMode() === 'interactions';

/**
 * Whether this process is the gateway and forwards every dispatch onto the broker's stream, for the workers to handle.
 */
export const forwardsDispatches = () => isGateway() && envParseBoolean('BROKER_ENABLED', false);
