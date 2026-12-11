import { finishAntiRaid } from '#lib/moderation/antiraid/announce';
import { ScheduledTask } from '@wolfstar/plugin-scheduled-tasks';
import type { Snowflake } from 'discord-api-types/v10';

export interface AntiRaidEndPayload {
	guildId: Snowflake;
	/** When the raid mode this job ends started: a newer raid mode of the guild is left alone. */
	startedAt: number;
}

/**
 * Ends the raid mode of a guild when its time runs out and tells the log channel. The mode is over by then whether this
 * runs or not, see `getAntiRaidMode`.
 */
export class UserTask extends ScheduledTask<'antiRaidEnd'> {
	public constructor(context: ScheduledTask.LoaderContext) {
		super(context, { waitForReady: true });
	}

	public override async run({ guildId, startedAt }: AntiRaidEndPayload) {
		await finishAntiRaid(guildId, startedAt);
		return null;
	}
}

declare module '@wolfstar/plugin-scheduled-tasks' {
	interface ScheduledTasks {
		antiRaidEnd: AntiRaidEndPayload;
	}
}
