// Preloaded into the built bot by `scripts/checkCommandSizes.ts` (`node --import`): once the pieces are loaded, it
// writes the commands the bot would register to `COMMANDS_DUMP_FILE` and exits, before the bot listens or connects to
// Discord.
import { Client } from '@wolfstar/http-framework';
import { writeFileSync } from 'node:fs';

const file = process.env.COMMANDS_DUMP_FILE;
// Bound first: a call to a function named `use` reads as a React hook to the linter.
const register = Client.use.bind(Client);
if (file) {
	register({
		name: 'wolfstar:commands-dump',
		enforce: 'post',
		postInitialization(client) {
			const load = client.load.bind(client);
			client.load = async (...args) => {
				await load(...args);
				const guilds = Object.fromEntries(client.registry.getLoadedGuildCommands());
				writeFileSync(file, JSON.stringify({ global: client.registry.getLoadedGlobalCommands(), guilds }));
				process.exit(0);
			};
		}
	});
}
