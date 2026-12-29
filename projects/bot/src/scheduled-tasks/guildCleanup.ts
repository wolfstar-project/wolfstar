import { runGuildCleanup } from '#lib/guild-cleanup/run';
import { ScheduledTask } from '@wolfstar/plugin-scheduled-tasks';

/**
 * Deletes, every day, the data of the guilds the bot was removed from at least 30 days ago, see `lib/guild-cleanup`.
 *
 * @remarks Only in production: a local bot may run on a copy of the database of another one, whose guilds it is not in.
 */
export class UserTask extends ScheduledTask<'guildCleanup'> {
	public constructor(context: ScheduledTask.LoaderContext) {
		// The gateway cache does not know every guild until the shards are connected:
		super(context, { pattern: '0 5 * * *', waitForReady: true });
	}

	public override async run() {
		if (process.env.NODE_ENV !== 'production') {
			return null;
		}

		// What it throws fails the job, which is logged and reported to Sentry:
		await runGuildCleanup();
		return null;
	}
}

declare module '@wolfstar/plugin-scheduled-tasks' {
	interface ScheduledTasks {
		guildCleanup: never;
	}
}
