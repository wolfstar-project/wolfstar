import { finishAntiRaid } from '#lib/moderation/antiraid/announce';
import { parseAntiRaidResponseState } from '#lib/moderation/antiraid/response';
import type { AntiRaidChange } from '#lib/moderation/antiraid/response';
import { ScheduledTask } from '@wolfstar/plugin-scheduled-tasks';
import type { GuildVerificationLevel, Snowflake } from 'discord-api-types/v10';

export interface AntiRaidEndPayload {
	guildId: Snowflake;
	/** When the raid mode this job ends started: a newer raid mode of the guild is left alone. */
	startedAt: number;
	/**
	 * The change of the verification level the raid mode made, kept in the job too so a level left raised is given
	 * back after a restart even when Redis lost the state. A job scheduled before it has none.
	 */
	verification?: AntiRaidChange<GuildVerificationLevel> | null;
}

/**
 * Ends the raid mode of a guild when its time runs out and tells the log channel. The mode is over by then whether this
 * runs or not, see `getAntiRaidMode`.
 */
export class UserTask extends ScheduledTask<'antiRaidEnd'> {
	public constructor(context: ScheduledTask.LoaderContext) {
		super(context, { waitForReady: true });
	}

	public override async run({ guildId, startedAt, verification }: AntiRaidEndPayload) {
		// The payload is read back from Redis, so it is parsed as anything that comes from outside:
		const saved = parseAntiRaidResponseState({ startedAt, verification, lockdownChannels: [], slowmodes: [] });
		await finishAntiRaid(guildId, startedAt, null, saved?.verification ?? null);
		return null;
	}
}

declare module '@wolfstar/plugin-scheduled-tasks' {
	interface ScheduledTasks {
		antiRaidEnd: AntiRaidEndPayload;
	}
}
