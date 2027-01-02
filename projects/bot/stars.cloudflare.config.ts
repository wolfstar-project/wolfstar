import { defineConfig } from '@wolfstar/http-framework/config';
import { fileURLToPath } from 'node:url';
import config from './stars.config';
import { aliasEntries } from './scripts/aliases';

// Vite builds this one, and the locales are in the bundle (`src/cloudflare.ts`):
const { tsdown: _tsdown, ...shared } = config;

/**
 * The build for Cloudflare Workers, which only answers the interactions (`BOT_MODE=interactions`):
 * `pnpm --filter wolfstar-bot build:cloudflare`.
 */
export default defineConfig({
	...shared,
	entry: 'src/cloudflare.ts',
	// The types are the ones of the build of `stars.config.ts`:
	codegen: {},
	env: {},
	build: { outDir: '.output' },
	experimental: {
		enableVite: true,
		enableNitro: true,
		nitro: {
			preset: 'cloudflare-module',
			compatibilityDate: '2026-12-01',
			cloudflare: {
				wrangler: {
					name: 'wolfstar-interactions',
					// The drain of the logs asks for `redirect: 'error'`, which a Worker refuses without it, and Sentry got none:
					compatibility_flags: ['fetch_redirect_error'],
					// Redis and PostgreSQL keep their connections between the requests, which only a Durable Object can:
					durable_objects: { bindings: [{ name: '$DurableObject', class_name: '$DurableObject' }] },
					migrations: [{ tag: 'v1', new_sqlite_classes: ['$DurableObject'] }],
					// The one of the beta website, in front of the PostgreSQL of the beta environment on Railway. It is not a secret:
					hyperdrive: [{ binding: 'HYPERDRIVE', id: 'e8347aa5f2f2420d81eebe933ec98cb7' }],
					// The logs of every request, and the errors grouped. The traces stay off: they keep the addresses the bot asks,
					// and the ones of the webhooks and the interactions of Discord hold their token.
					observability: {
						enabled: true,
						logs: { enabled: true, head_sampling_rate: 1, invocation_logs: true },
						traces: { enabled: false },
						issues: { enabled: true },
						redact_query_string: true
					},
					// Of each call, 30 seconds by default. A call takes some 30 milliseconds, but one that lists the members of a big
					// server takes more, and one that goes past the limit restarts the bot for everybody:
					limits: { cpu_ms: 5000 },
					workers_dev: true,
					preview_urls: false,
					vars: { BOT_MODE: 'interactions' }
				}
			}
		}
	},
	vite: {
		resolve: {
			alias: [
				...aliasEntries,
				// It runs the CLI of Varlock, which a Worker cannot. The secrets of the Worker are in `process.env` already:
				{ find: 'varlock/auto-load', replacement: fileURLToPath(new URL('scripts/cloudflare/empty.ts', import.meta.url)) },
				// An optional native module of the gateway connection, which this build never opens:
				{ find: 'zlib-sync', replacement: fileURLToPath(new URL('scripts/cloudflare/empty.ts', import.meta.url)) }
			]
		}
	}
});
