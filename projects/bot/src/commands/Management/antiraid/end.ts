import { AntiRaidRoot } from '#lib/moderation/antiraid/commands';
import { finishAntiRaid } from '#lib/moderation/antiraid/announce';
import { createTranslator } from '#lib/structures/commands/utils';
import type { GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { renderStatus } from '#utils/status';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { MessageFlags } from 'discord-api-types/v10';

const Root = AntiRaidRoot;

/**
 * `/antiraid end`, see the `antiraid` parent command. Ends the raid mode of the server before its time runs out. The
 * members held by the verification stay there: the moderators let them in from the dashboard or with `/verify`.
 */
@RegisterAsSubcommand('antiraid', (builder) => applyLocalizedBuilder(builder, `${Root}:end`))
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });

		const ended = await finishAntiRaid(interaction.guildId, undefined, interaction.user.id);
		return deferred.update(renderStatus(ended ? 'success' : 'info', t(ended ? `${Root}:ended` : `${Root}:notRaidMode`)));
	}
}
