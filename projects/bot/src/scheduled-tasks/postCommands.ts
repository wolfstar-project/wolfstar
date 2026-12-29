import { ScheduledTask } from '@wolfstar/plugin-scheduled-tasks';
import { container } from '@wolfstar/http-framework';
import { blueBright, green, red } from 'colorette';

const header = blueBright('[POST COMMANDS]');

/**
 * Posts, every three days, the list of the commands of the bot to discordbotlist.com, which shows it on the page of
 * the bot.
 *
 * @remarks
 *
 * The body is the commands as the registry writes them to Discord, the context menu commands included. A server only
 * command such as `/setup` is not in the registry. Only production posts, and only with `DISCORD_BOT_LIST_TOKEN` set.
 * The day of the month decides the run, so the gap is shorter at the end of a month.
 */
export class UserTask extends ScheduledTask<'postCommands'> {
	public constructor(context: ScheduledTask.LoaderContext) {
		super(context, { pattern: '0 4 */3 * *' });
	}

	public override async run() {
		const token = process.env.DISCORD_BOT_LIST_TOKEN;
		if (process.env.NODE_ENV !== 'production' || !token) {
			return null;
		}

		const commands = container.applicationCommandRegistry.toJSON();
		const url = `https://discordbotlist.com/api/v1/bots/${process.env.CLIENT_ID}/commands`;

		try {
			const response = await fetch(url, {
				body: JSON.stringify(commands),
				headers: { 'content-type': 'application/json', authorization: `Bot ${token}` },
				method: 'POST'
			});
			if (response.ok) {
				container.logger.trace(`${header} ${green('discordbotlist.com')} [ ${commands.length} [C] ]`);
			} else {
				container.logger.warn(`${header} ${red('discordbotlist.com')} answered ${response.status}`);
			}
		} catch (error) {
			// The next run in three days posts the list again:
			container.logger.warn(`${header} ${red('discordbotlist.com')} could not be reached`, error);
		}

		return null;
	}
}

declare module '@wolfstar/plugin-scheduled-tasks' {
	interface ScheduledTasks {
		postCommands: never;
	}
}
