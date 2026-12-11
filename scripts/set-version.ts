import { applyVersion, isVersion } from './lib/version.ts';

// Usage: pnpm version:set 7.2.0
// Changes the version of the bot everywhere it is written: both package.json files and the CLIENT_VERSION that the
// startup banner and the translations show. The Release workflow refuses a stable release when they differ.
const version = process.argv[2];

if (!version || !isVersion(version)) {
	console.error('Usage: pnpm version:set <major.minor.patch>, for example pnpm version:set 7.2.0');
	process.exit(1);
}

await applyVersion(new URL('../', import.meta.url), version);
console.log(`The bot is now at ${version}.`);
