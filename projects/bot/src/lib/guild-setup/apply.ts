import { writeSettings } from '#lib/database';
import { getSetupChanges, getSetupChannelFields, isEventsChannelChanged, isLogChannelChanged, type SetupDraft } from '#lib/guild-setup/draft';
import { getOnboardingChannelProblem, type OnboardingChannelProblem } from '#lib/onboarding/discord';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * A channel of the draft that the bot cannot post in.
 */
export interface SetupChannelProblem {
	readonly channelId: Snowflake;
	readonly problem: OnboardingChannelProblem;
}

/**
 * Checks the channels the draft will write, which are the ones of the modules that are on that the setup changes, so a log is never switched
 * to a channel the bot cannot post in.
 *
 * @returns The first channel the bot cannot post in, `null` when every one is fine.
 */
export async function findSetupChannelProblem(guildId: Snowflake, draft: SetupDraft): Promise<SetupChannelProblem | null> {
	const fields = getSetupChannelFields(draft);
	const channels = [
		fields.moderation && isLogChannelChanged(draft, 'moderationChannel') ? draft.moderationChannel : null,
		fields.automod && isLogChannelChanged(draft, 'automodChannel') ? draft.automodChannel : null,
		// The event log channel of a configured server stays what it was unless the setup changes it, whatever it is:
		fields.events && isEventsChannelChanged(draft) ? draft.eventsChannel : null
	].filter((channelId): channelId is Snowflake => channelId !== null);

	for (const channelId of new Set(channels)) {
		const problem = await getOnboardingChannelProblem(guildId, channelId);
		if (problem !== null) return { channelId, problem };
	}

	return null;
}

/**
 * Writes what the draft chose, in one transaction, as one entry of the settings activity of the administrator.
 */
export function applySetup(guildId: Snowflake, administratorId: Snowflake, draft: SetupDraft): Promise<void> {
	return writeSettings(guildId, getSetupChanges(draft), administratorId);
}
