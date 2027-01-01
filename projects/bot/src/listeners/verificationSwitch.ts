import { resumeVerification } from '#lib/verification/timeLimits';
import { Events } from '#lib/types/Enums';
import { ApplyOptions } from '@wolfstar/decorators';
import { Listener } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * Gives the members who wait their time limit again when a write of the bot switches the verification on: the panel,
 * `/conf`, the settings menu or an import. See `resumeVerification`.
 */
@ApplyOptions<Listener.Options>({ emitter: 'client', event: Events.VerificationSwitch })
export class UserListener extends Listener {
	public run(guildId: Snowflake, previous: boolean, next: boolean) {
		return resumeVerification(guildId, previous, next);
	}
}
