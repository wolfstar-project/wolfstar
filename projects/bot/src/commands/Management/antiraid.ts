import { AntiRaidRoot } from '#lib/moderation/antiraid/commands';
import { ApplyOptions } from '@wolfstar/decorators';
import { RegisterCommand } from '@wolfstar/http-framework';
import { applyLocalizedBuilder } from '@wolfstar/plugin-i18next';
import { Subcommand } from '@wolfstar/plugin-subcommands-advanced';
import { ApplicationIntegrationType, InteractionContextType, PermissionFlagsBits } from 'discord-api-types/v10';

/**
 * The parent of the `antiraid` subcommands (`show`, `enable`, `disable`, `start` and `end`), which are wired onto this
 * command by `@wolfstar/plugin-subcommands-advanced`. The Anti-Raid counts the joins and, past a threshold, puts the
 * server in raid mode: the members who join meanwhile are held at the checkpoint of the Join Guard or kicked, see
 * `lib/moderation/antiraid`.
 */
@ApplyOptions<Subcommand.Options>({ preconditions: ['administrator'] })
@RegisterCommand((builder) =>
	applyLocalizedBuilder(builder, `${AntiRaidRoot}:antiraid`)
		.setContexts(InteractionContextType.Guild)
		.setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
)
export class UserCommand extends Subcommand {}
