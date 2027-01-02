// The entry of the build for Cloudflare Workers (`stars.cloudflare.config.ts`), which only answers the interactions: the
// gateway process keeps the connection to Discord, the scheduled tasks and the API. The environment comes from the
// bindings of the Worker, which Varlock validates when it is deployed (`varlock-wrangler`) and not here.
/// <reference types="vite/types/importMeta.d.ts" />
import { createClient, loadAll } from '#lib/Client';
import { createResources } from '#lib/i18n/resources';
import { initializeApp } from '#lib/setup/all';
import type { ResourceKey } from 'i18next';
// @ts-expect-error A module of the runtime of Workers, whose types are not installed.
import { env } from 'cloudflare:workers';

/** The bindings of `stars.cloudflare.config.ts` that are not in `process.env`. */
const { HYPERDRIVE: hyperdrive } = env as { HYPERDRIVE?: { connectionString: string } };

const locales = import.meta.glob<ResourceKey>('./locales/**/*.json', { eager: true, import: 'default' });
// The shared commands add their locales from a directory, which a Worker does not have:
const sharedLocales = import.meta.glob<ResourceKey>('../node_modules/@wolfstar/shared-http-pieces/src/locales/**/*.json', {
	eager: true,
	import: 'default'
});

let created = false;

/**
 * Starts the bot with the first request: a Worker refuses timers and connections while its modules are evaluated. When
 * it fails (Redis is not there yet), the next request calls it again, for the same client.
 */
export default async function start() {
	if (!created) {
		// The database is behind a Hyperdrive, whose address a Worker may only read while it handles a request:
		if (hyperdrive) {
			process.env.DATABASE_URL = hyperdrive.connectionString;
		}
		initializeApp();
		createClient({ resources: createResources(sharedLocales, locales) });
		created = true;
	}
	await loadAll();
}
