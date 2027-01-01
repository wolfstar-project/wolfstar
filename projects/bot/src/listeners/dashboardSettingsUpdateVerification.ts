import { applyVerificationStages } from '#lib/verification/timeLimits';
import { Events } from '#lib/types';
import { ApplyOptions } from '@wolfstar/decorators';
import { Listener } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * The keys the dashboard names when it writes the verification: `verification` for the stages, which are rows and not
 * keys of the settings, and the module's switch, since a module switched on again gives the members who wait their time
 * limit back.
 */
const SwitchKey = 'verificationEnabled';
const VerificationDashboardKeys = ['verification', SwitchKey];

/**
 * Makes the stages the dashboard saved apply to the members who wait, see `applyVerificationStages`: a limit made
 * shorter, or added, acts at once, and a member whose stage was deleted or disabled goes on to the next one.
 */
@ApplyOptions<Listener.Options>({ emitter: 'client', event: Events.DashboardSettingsUpdate })
export class UserListener extends Listener {
	public async run(guildId: Snowflake, keys: ReadonlyArray<string>) {
		if (!VerificationDashboardKeys.some((key) => keys.includes(key))) {
			return;
		}
		// Only the keys that changed are named, and nothing is done while the module is off:
		await applyVerificationStages(guildId, 'the dashboard wrote the stages', keys.includes(SwitchKey));
	}
}
