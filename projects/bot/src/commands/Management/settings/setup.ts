import { openSetupDraft, renderSetup } from '#lib/guild-setup/session';
import { RequiresServerSettingsManagement } from '#lib/structures/commands/permissions';
import { createTranslator, type GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { MessageFlags } from 'discord-api-types/v10';

/**
 * `/settings setup`, see the `settings` parent command.
 *
 * Opens the first setup of the server: the modules, the channels the bot posts in, the roles of the staff and the
 * language, one step at a time, the same steps the dashboard's setup has. The bot offers it with a button when it joins
 * a server, and this runs it again for a server that skipped it or wants to start over.
 *
 * @remarks The clicks are handled by the `guildSetup` interaction handler, and only the administrator who ran the
 * command can use it. It requires who manages the settings, as `/settings server` does.
 */
@RegisterAsSubcommand('settings', (builder) => applyLocalizedBuilder(builder, 'commands/conf:settingsSetup'))
export class UserCommand extends Command {
	@RequiresServerSettingsManagement()
	public override async chatInputRun(interaction: GuildChatInputInteraction) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });
		const draft = await openSetupDraft(interaction.guildId, interaction.user.id);
		return deferred.update(await renderSetup(t, interaction.guildId, interaction.user.id, draft));
	}
}
