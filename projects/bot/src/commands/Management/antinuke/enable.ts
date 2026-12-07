import { writeSettings } from '#lib/database';
import { readAntiNukeTrust } from '#lib/moderation/antinuke/access';
import { AntiNukeRoot } from '#lib/moderation/antinuke/commands';
import { announceAntiNukeChange, readAntiNukeConfig } from '#lib/moderation/antinuke/store';
import { createTranslator, type GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { renderStatus } from '#utils/status';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { MessageFlags } from 'discord-api-types/v10';

const Root = AntiNukeRoot;

/**
 * `/antinuke enable`, see the `antinuke` parent command. Turns the Anti-Nuke on: what the members do to
 * the server is counted, and who goes past a threshold is stopped. Only the owner and the immune users may.
 */
@RegisterAsSubcommand('antinuke', (builder) => applyLocalizedBuilder(builder, `${Root}:enable`))
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const { guildId } = interaction;
		const userId = interaction.user.id;
		// The trust and the settings are read before the answer, which may outlast the three seconds Discord gives:
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });
		if (!(await readAntiNukeTrust(guildId, userId))) return deferred.update(renderStatus('error', t(`${Root}:deniedNotTrusted`)));

		const { settings } = await readAntiNukeConfig(guildId);
		if (settings.antiNukeEnabled) return deferred.update(renderStatus('info', t(`${Root}:alreadyEnabled`)));

		await writeSettings(guildId, { antiNukeEnabled: true }, userId);
		announceAntiNukeChange(guildId);
		return deferred.update(renderStatus('success', t(`${Root}:enabled`)));
	}
}
