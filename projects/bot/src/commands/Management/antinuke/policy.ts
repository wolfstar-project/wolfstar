import { readSettings } from '#lib/database';
import { readAntiNukeTrust } from '#lib/moderation/antinuke/access';
import { AntiNukePunishmentKeys, AntiNukeRoot, formatAntiNukePolicy } from '#lib/moderation/antinuke/commands';
import { getAntiNukeCategoryKey } from '#lib/moderation/antinuke/render';
import { announceAntiNukeChange, readAntiNukeConfig, resolveAntiNukePolicy } from '#lib/moderation/antinuke/store';
import { createTranslator, type GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { renderStatus } from '#utils/status';
import { applyLocalizedBuilder, createLocalizedChoice, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { MessageFlags } from 'discord-api-types/v10';
import {
	AntiNukeCategories,
	AntiNukePunishments,
	AntiNukeThresholdLimits,
	AntiNukeTimeoutLimits,
	AntiNukeWindowLimits,
	DefaultAntiNukePolicies,
	deleteAntiNukePolicy,
	writeAntiNukePolicy,
	type AntiNukePolicy
} from 'wolfstar-database';

const Root = AntiNukeRoot;

/**
 * `/antinuke policy`, see the `antinuke` parent command. Changes the policy of a category: whether it is counted, how
 * many actions within how long cross its threshold, and what is done to who crosses it. Only the options that are given
 * change, and `reset` puts the default policy back. Only the owner and the immune users may.
 */
@RegisterAsSubcommand('antinuke', (builder) =>
	applyLocalizedBuilder(builder, `${Root}:policy`)
		.addStringOption((option) =>
			applyLocalizedBuilder(option, `${Root}:optionsCategory`)
				.setRequired(true)
				.setChoices(...AntiNukeCategories.map((category) => createLocalizedChoice(getAntiNukeCategoryKey(category), { value: category })))
		)
		.addBooleanOption((option) => applyLocalizedBuilder(option, `${Root}:optionsEnabled`))
		.addIntegerOption((option) =>
			applyLocalizedBuilder(option, `${Root}:optionsThreshold`)
				.setMinValue(AntiNukeThresholdLimits.minimum)
				.setMaxValue(AntiNukeThresholdLimits.maximum)
		)
		.addIntegerOption((option) =>
			applyLocalizedBuilder(option, `${Root}:optionsWindow`).setMinValue(AntiNukeWindowLimits.minimum).setMaxValue(AntiNukeWindowLimits.maximum)
		)
		.addStringOption((option) =>
			applyLocalizedBuilder(option, `${Root}:optionsPunishment`).setChoices(
				...AntiNukePunishments.map((punishment) => createLocalizedChoice(AntiNukePunishmentKeys[punishment], { value: punishment }))
			)
		)
		.addIntegerOption((option) =>
			applyLocalizedBuilder(option, `${Root}:optionsDuration`)
				.setMinValue(AntiNukeTimeoutLimits.minimum)
				.setMaxValue(AntiNukeTimeoutLimits.maximum)
		)
		.addBooleanOption((option) => applyLocalizedBuilder(option, `${Root}:optionsReset`))
)
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction, options: Command.OptionsOf<'antinuke policy'>) {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const { guildId } = interaction;
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });
		if (!(await readAntiNukeTrust(guildId, interaction.user.id))) return deferred.update(renderStatus('error', t(`${Root}:deniedNotTrusted`)));

		const { category } = options;
		const { prisma } = this.container;
		if (options.reset) {
			await deleteAntiNukePolicy(prisma, guildId, category);
			announceAntiNukeChange(guildId);
			return deferred.update(
				renderStatus('success', t(`${Root}:policyReset`, { policy: formatAntiNukePolicy(t, DefaultAntiNukePolicies[category]) }))
			);
		}

		const { policies } = await readAntiNukeConfig(guildId);
		const current = resolveAntiNukePolicy(policies, category);
		const next: AntiNukePolicy = {
			category,
			enabled: options.enabled ?? current.enabled,
			threshold: options.threshold ?? current.threshold,
			window: options.window ?? current.window,
			punishment: options.punishment ?? current.punishment,
			duration: options.duration ?? current.duration
		};
		if (
			next.enabled === current.enabled &&
			next.threshold === current.threshold &&
			next.window === current.window &&
			next.punishment === current.punishment &&
			next.duration === current.duration
		) {
			return deferred.update(renderStatus('info', t(`${Root}:policyNothing`, { policy: formatAntiNukePolicy(t, current) })));
		}

		const { language } = await readSettings(guildId);
		await writeAntiNukePolicy(prisma, guildId, next, language);
		announceAntiNukeChange(guildId);
		return deferred.update(renderStatus('success', t(`${Root}:policyUpdated`, { policy: formatAntiNukePolicy(t, next) })));
	}
}
