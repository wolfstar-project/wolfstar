import { readSettings } from '#lib/database';
import { createTranslator } from '#lib/structures/commands/utils';
import type { SettingsMenuContext } from '#lib/structures/settings-menu/render';
import { container } from '@wolfstar/http-framework';
import { getSupportedUserLanguageT, type Target } from '@wolfstar/plugin-i18next';
import type { Snowflake } from 'discord-api-types/v10';
import { fetchAppealForms } from 'wolfstar-database';

export * from '#lib/structures/settings-menu/expired';
export * from '#lib/structures/settings-menu/ids';
export * from '#lib/structures/settings-menu/render';
export * from '#lib/structures/settings-menu/transfer';
export * from '#lib/structures/settings-menu/user';
export * from '#lib/structures/settings-menu/values';

/**
 * Creates the context the settings menu is rendered with: the language of the user, the guild and its settings.
 *
 * @param interaction - The interaction the menu answers.
 * @param guildId - The ID of the guild the settings are of.
 * @param ownerId - The user who opened the menu.
 */
export async function createSettingsMenuContext(interaction: Target, guildId: Snowflake, ownerId: Snowflake): Promise<SettingsMenuContext> {
	const guild = await container.gatewayClient.guilds.fetch(guildId);
	const t = getSupportedUserLanguageT(interaction);
	return {
		t: createTranslator(t),
		locale: t.lng,
		ownerId,
		guild,
		settings: await readSettings(guildId),
		appealForms: await fetchAppealForms(container.prisma, guildId)
	};
}
