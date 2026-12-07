import { AntiNukeRoot } from '#lib/moderation/antinuke/commands';
import { ApplyOptions } from '@wolfstar/decorators';
import { RegisterCommand } from '@wolfstar/http-framework';
import { applyLocalizedBuilder } from '@wolfstar/plugin-i18next';
import { Subcommand } from '@wolfstar/plugin-subcommands-advanced';
import { ApplicationIntegrationType, InteractionContextType, PermissionFlagsBits } from 'discord-api-types/v10';

/**
 * The parent of the `antinuke` subcommands (`show`, `enable`, `disable` and `policy`), which are wired onto this
 * command by `@wolfstar/plugin-subcommands-advanced`. The Anti-Nuke counts what a member does to the server from the
 * audit log and stops who goes past a threshold, see `lib/moderation/antinuke`. The administrators read it; only the
 * owner and the immune users change it, which the subcommands that write check.
 */
@ApplyOptions<Subcommand.Options>({ preconditions: ['administrator'] })
@RegisterCommand((builder) =>
	applyLocalizedBuilder(builder, `${AntiNukeRoot}:antinuke`)
		.setContexts(InteractionContextType.Guild)
		.setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
)
export class UserCommand extends Subcommand {}
