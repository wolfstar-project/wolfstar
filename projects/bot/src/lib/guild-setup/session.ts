import { hasGuildSettings, readSettings } from '#lib/database';
import { createSetupDraft, loadSetupDraft, saveSetupDraft, type SetupDraft } from '#lib/guild-setup/draft';
import { renderSetupStep } from '#lib/guild-setup/render';
import { getAvailableLanguages } from '#lib/structures/settings-menu/values';
import type { Translator } from '#lib/structures/commands/utils';
import { withSharedLock } from '#utils/locks';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * What the clicks of one setup take turns on: the draft is read and written back by the opening, every edit and Finish.
 */
export function getSetupLockKey(guildId: Snowflake, ownerId: Snowflake): string {
	return `guild-setup:${guildId}:${ownerId}`;
}

/**
 * Opens the setup for an administrator: where they left it when they chose something less than an hour ago, a new
 * draft otherwise.
 *
 * @returns The draft, which is kept for the clicks that follow.
 */
export function openSetupDraft(guildId: Snowflake, ownerId: Snowflake): Promise<SetupDraft> {
	// Two openings at once (a double click) find no draft together, and the slower would put a new one over the choices
	// the first already got, so they take the turns the edits take:
	return withSharedLock(getSetupLockKey(guildId, ownerId), async () => {
		const saved = await loadSetupDraft(guildId, ownerId);
		if (saved !== null) return saved;

		const [settings, configured] = await Promise.all([readSettings(guildId), hasGuildSettings(guildId)]);
		const draft = createSetupDraft(settings, configured);
		await saveSetupDraft(guildId, ownerId, draft);
		return draft;
	});
}

/**
 * Renders the setup as it is for the draft, reading the name of the server.
 */
export async function renderSetup(t: Translator, guildId: Snowflake, ownerId: Snowflake, draft: SetupDraft, notice: string | null = null) {
	const guild = await container.gatewayClient.guilds.fetch(guildId);
	return renderSetupStep({ t, ownerId, guildName: guild.name, draft, languages: getAvailableLanguages(), notice });
}
