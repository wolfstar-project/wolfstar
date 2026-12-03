import { hasGuildSettings } from '#lib/database';
import { removeSetupCommand, withdrawSetupCommand } from '#lib/guild-setup/command';
import { openSetupDraft, renderSetup } from '#lib/guild-setup/session';
import { RequiresServerSettingsManagement } from '#lib/structures/commands/permissions';
import { createTranslator, type GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { renderStatusUpdate } from '#utils/status';
import { Command, RegisterCommand } from '@wolfstar/http-framework';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { ApplicationIntegrationType, InteractionContextType, MessageFlags, PermissionFlagsBits } from 'discord-api-types/v10';

/**
 * `/setup`, the standalone command for the first setup of a server.
 *
 * Opens the first setup of the server: the modules, the channels the bot posts in, the roles of the staff and the
 * language, the same steps the dashboard's setup has. The bot offers it with a button when it joins a server, and adds
 * this command to that server only, for who closed the panel or missed the message. Once the setup is saved the command
 * is removed: `/settings server` and the dashboard change the settings from then on.
 *
 * @remarks The clicks are handled by the `guildSetup` interaction handler, and only the administrator who ran the
 * command can use it. It requires who manages the settings, as `/settings server` does; Discord offers it to members with {@link PermissionFlagsBits.ManageGuild} by default, as it does the other management commands, and the server can change that in its integrations.
 */
@RegisterCommand((builder) =>
	applyLocalizedBuilder(builder, 'commands/setup:setup')
		.setContexts(InteractionContextType.Guild)
		.setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
)
export class UserCommand extends Command {
	public override onLoad() {
		// Only the servers that are not set up have it, see `addSetupCommand`:
		withdrawSetupCommand(this.container.applicationCommandRegistry, this.constructor as typeof Command);
		return super.onLoad();
	}

	@RequiresServerSettingsManagement()
	public override async chatInputRun(interaction: GuildChatInputInteraction) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });

		// A server that was set up on the dashboard still has the command, as only the setup of Discord removes it:
		if (await hasGuildSettings(interaction.guildId)) {
			await removeSetupCommand(interaction.guildId).catch((error) =>
				this.container.logger.warn(`[Setup] Could not remove /setup from ${interaction.guildId}:`, error)
			);
			return deferred.update(renderStatusUpdate('info', t('commands/setup:alreadySetUp')));
		}

		const draft = await openSetupDraft(interaction.guildId, interaction.user.id);
		return deferred.update(await renderSetup(t, interaction.guildId, interaction.user.id, draft));
	}
}
