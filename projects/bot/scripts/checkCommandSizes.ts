// Fails when a command the built bot registers is bigger than Discord takes (`MaximumCommandSize`): Discord refuses it
// when the bot starts, the bot only logs that the registration failed, and the command stays as it was deployed.
// Run it after `stars build`, with the values the bot needs to reach `client.load()` (the CI job `i18n` has them).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCommandSize, MaximumCommandSize } from './lib/commandSize.ts';
import type { SizedPart } from './lib/commandSize.ts';

const root = join(import.meta.dirname, '..');
const directory = mkdtempSync(join(tmpdir(), 'wolfstar-commands-'));
const file = join(directory, 'commands.json');

try {
	const result = spawnSync(process.execPath, ['--import', new URL('commandsDump.ts', import.meta.url).href, 'dist/main.mjs'], {
		cwd: root,
		env: { ...process.env, COMMANDS_DUMP_FILE: file, STARS_COMMANDS_DUMP: '1' },
		stdio: ['ignore', 'ignore', 'inherit']
	});
	if (result.status !== 0) {
		console.error(`The bot exited with code ${result.status} before it loaded its commands. Build it first with \`stars build\`.`);
		process.exit(1);
	}

	const { global, guilds } = JSON.parse(readFileSync(file, 'utf8')) as { global: Array<SizedPart>; guilds: Record<string, Array<SizedPart>> };
	const sizes = [...global, ...Object.values(guilds).flat()]
		.map((command) => ({ name: command.name ?? '?', size: getCommandSize(command) }))
		.sort((a, b) => b.size - a.size);

	console.log(`The largest commands, of ${MaximumCommandSize} characters at most:`);
	for (const { name, size } of sizes.slice(0, 5)) {
		console.log(`  /${name}: ${size}`);
	}

	const offenders = sizes.filter(({ size }) => size > MaximumCommandSize);
	if (offenders.length > 0) {
		console.error(`Discord refuses ${offenders.map(({ name, size }) => `/${name} (${size})`).join(', ')}: shorten its texts or split it.`);
		process.exit(1);
	}
} finally {
	rmSync(directory, { recursive: true, force: true });
}
