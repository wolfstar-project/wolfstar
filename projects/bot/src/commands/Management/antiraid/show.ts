import { AntiRaidRoot, readAntiRaidSummary, renderAntiRaidSummary } from '#lib/moderation/antiraid/commands';
import { createTranslator } from '#lib/structures/commands/utils';
import type { GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { MessageFlags } from 'discord-api-types/v10';

/**
 * `/antiraid show`, see the `antiraid` parent command. Shows how the Anti-Raid is set up, the raid mode when the server
 * is in one, and what keeps it from acting.
 */
@RegisterAsSubcommand('antiraid', (builder) => applyLocalizedBuilder(builder, `${AntiRaidRoot}:show`))
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });
		return deferred.update(renderAntiRaidSummary(t, await readAntiRaidSummary(interaction.guildId)));
	}
}
