import { AntiNukeRoot, readAntiNukePermissionProblems, renderAntiNukeSummary } from '#lib/moderation/antinuke/commands';
import { readAntiNukeConfig, resolveAntiNukePolicy } from '#lib/moderation/antinuke/store';
import { createTranslator, type GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { MessageFlags } from 'discord-api-types/v10';
import { AntiNukeCategories, fetchRecentAntiNukeIncidents } from 'wolfstar-database';

/**
 * How many incidents the summary lists.
 */
const ListedIncidents = 5;

/**
 * `/antinuke show`, see the `antinuke` parent command. Shows how the Anti-Nuke is set up, what keeps it from acting,
 * and its latest incidents.
 */
@RegisterAsSubcommand('antinuke', (builder) => applyLocalizedBuilder(builder, `${AntiNukeRoot}:show`))
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });
		const { guildId } = interaction;
		const config = await readAntiNukeConfig(guildId);
		const policies = AntiNukeCategories.map((category) => resolveAntiNukePolicy(config.policies, category));
		const [incidents, problems] = await Promise.all([
			fetchRecentAntiNukeIncidents(this.container.prisma.orm, guildId, ListedIncidents),
			readAntiNukePermissionProblems(guildId, policies)
		]);
		return deferred.update(renderAntiNukeSummary(t, { config, incidents, problems }));
	}
}
