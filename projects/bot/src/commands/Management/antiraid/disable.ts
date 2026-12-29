import { writeSettings } from '#lib/database';
import { AntiRaidRoot } from '#lib/moderation/antiraid/commands';
import { announceAntiRaidChange, readAntiRaidSettings } from '#lib/moderation/antiraid/store';
import { createTranslator } from '#lib/structures/commands/utils';
import type { GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { renderStatus } from '#utils/status';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { MessageFlags } from 'discord-api-types/v10';

const Root = AntiRaidRoot;

/**
 * `/antiraid disable`, see the `antiraid` parent command. Turns the Anti-Raid off. The settings are kept.
 */
@RegisterAsSubcommand('antiraid', (builder) => applyLocalizedBuilder(builder, `${Root}:disable`))
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const { guildId } = interaction;
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });

		const settings = await readAntiRaidSettings(guildId);
		if (!settings.antiRaidEnabled) {
			return deferred.update(renderStatus('info', t(`${Root}:alreadyDisabled`)));
		}

		await writeSettings(guildId, { antiRaidEnabled: false }, interaction.user.id);
		announceAntiRaidChange(guildId);
		return deferred.update(renderStatus('success', t(`${Root}:disabled`)));
	}
}
