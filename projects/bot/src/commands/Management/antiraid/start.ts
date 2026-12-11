import { AntiRaidRoot, renderAntiRaidOff } from '#lib/moderation/antiraid/commands';
import { startAntiRaidMode } from '#lib/moderation/antiraid/mode';
import { readAntiRaidSettings } from '#lib/moderation/antiraid/store';
import { beginAntiRaid } from '#lib/moderation/antiraid/track';
import { createTranslator } from '#lib/structures/commands/utils';
import type { GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { renderStatus } from '#utils/status';
import { time, TimestampStyles } from '@discordjs/formatters';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { MessageFlags } from 'discord-api-types/v10';

const Root = AntiRaidRoot;

/**
 * `/antiraid start`, see the `antiraid` parent command. Puts the server in raid mode by hand, for `anti-raid.duration`
 * seconds, as if the joins had crossed the threshold.
 */
@RegisterAsSubcommand('antiraid', (builder) => applyLocalizedBuilder(builder, `${Root}:start`))
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const { guildId } = interaction;
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });

		const settings = await readAntiRaidSettings(guildId);
		if (!settings.antiRaidEnabled) {
			return deferred.update(renderAntiRaidOff(t));
		}

		const { mode, started } = await startAntiRaidMode(guildId, { kind: 'Manual', moderatorId: interaction.user.id }, settings.antiRaidDuration);
		const ends = time(Math.round(mode.endsAt / 1000), TimestampStyles.RelativeTime);
		if (!started) {
			return deferred.update(renderStatus('info', t(`${Root}:alreadyRaidMode`, { time: ends })));
		}

		await beginAntiRaid(guildId, mode, settings);
		return deferred.update(renderStatus('success', t(`${Root}:started`, { time: ends })));
	}
}
