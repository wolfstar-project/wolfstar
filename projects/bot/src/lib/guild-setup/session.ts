import { hasGuildSettings, readSettings } from '#lib/database';
import { createSetupDraft, loadSetupDraft, saveSetupDraft, type SetupDraft } from '#lib/guild-setup/draft';
import { renderSetupStep } from '#lib/guild-setup/render';
import { getAvailableLanguages } from '#lib/structures/settings-menu/values';
import type { Translator } from '#lib/structures/commands/utils';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * Opens the setup for an administrator: where they left it when they chose something less than an hour ago, a new
 * draft otherwise.
 *
 * @returns The draft, which is kept for the clicks that follow.
 */
export async function openSetupDraft(guildId: Snowflake, ownerId: Snowflake): Promise<SetupDraft> {
	const saved = await loadSetupDraft(guildId, ownerId);
	if (saved !== null) return saved;

	const [settings, configured] = await Promise.all([readSettings(guildId), hasGuildSettings(guildId)]);
	const draft = createSetupDraft(settings, configured);
	await saveSetupDraft(guildId, ownerId, draft);
	return draft;
}

/**
 * Renders the setup as it is for the draft, reading the name of the server.
 */
export async function renderSetup(t: Translator, guildId: Snowflake, ownerId: Snowflake, draft: SetupDraft, notice: string | null = null) {
	const guild = await container.gatewayClient.guilds.fetch(guildId);
	return renderSetupStep({ t, ownerId, guildName: guild.name, draft, languages: getAvailableLanguages(), notice });
}
