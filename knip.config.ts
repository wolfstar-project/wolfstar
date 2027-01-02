import type { KnipConfig } from 'knip';

export default {
	// The exports of `src/lib` are auto-imported by the Stars CLI, which knip cannot see: an export it reports as unused
	// may be used without an import. They are reported, but do not fail the run.
	rules: {
		exports: 'warn',
		types: 'warn',
		enumMembers: 'warn'
	},
	workspaces: {
		'.': {
			entry: ['scripts/**/*.{ts,mjs}', 'golar.config.ts', 'taze.config.ts'],
			project: ['scripts/**/*.{ts,mjs}', '*.config.ts'],
			ignoreDependencies: [
				// Extended by `tsconfig.base.json`:
				'@sapphire/ts-config',
				// The path of the commitizen adapter, in `package.json#config`:
				'cz-conventional-changelog',
				// The build tool the Stars CLI of the bot runs:
				'tsdown'
			]
		},
		'projects/bot': {
			// The pieces are loaded from their directories by the framework, and the worker by its path: nothing imports them.
			entry: [
				'src/main.ts',
				'src/{commands,interaction-handlers,listeners,preconditions,routes,scheduled-tasks,serializers}/**/*.ts',
				'src/lib/moderation/workers/worker.mts',
				// The drain of the logger module in `stars.config.ts`, which names it by its path:
				'src/evlog-drain.ts',
				'scripts/*.{ts,mjs}',
				'stars.config.ts',
				// The build for Cloudflare Workers, its entry and the module it aliases to nothing:
				'stars.cloudflare.config.ts',
				'src/cloudflare.ts',
				'scripts/cloudflare/*.ts',
				'tests/**/*.ts'
			],
			project: ['src/**/*.{ts,mts}', 'scripts/**/*.{ts,mjs}', 'tests/**/*.ts'],
			// Kept although nothing imports them yet: the barrels of `src/lib`.
			// `env.d.ts` is written by Varlock and only declares globals, so nothing imports it either.
			ignore: ['src/lib/**/index.ts', 'src/@types/env.d.ts'],
			// The Stars CLI imports the plugins of `dependencies` by itself (`/register`), or through `modules` of `stars.config.ts`:
			// The preset of Nitro for Cloudflare needs `unenv` in the project, and adds it when it is not there:
			ignoreDependencies: ['@wolfstar/plugin-.+', 'unenv']
		},
		'projects/shared': {
			entry: ['tests/**/*.ts'],
			project: ['src/**/*.ts', 'tests/**/*.ts']
		},
		'projects/database': {
			entry: ['tests/**/*.ts'],
			project: ['src/**/*.ts', 'scripts/**/*.ts', 'tests/**/*.ts']
		}
	}
} satisfies KnipConfig;
