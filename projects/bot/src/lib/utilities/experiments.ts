import { container } from '@wolfstar/http-framework';

/**
 * The experiments of this bot, by the key Ring knows them by (`{YYYYMMDD}-{bot}-{category}-{name}`, made when the
 * experiment is created in Ring). A key that Ring does not have is an experiment that is off for every server.
 */
export const ExperimentKeys = {
	/** The components layout of the logs of the events, behind the `logs.components-layout` setting. */
	LogsComponentsLayout: '20261218-wolfstar-logs-components-layout',
	/** The overflow menu under the logs of the auto-moderation rules, see `lib/moderation/automod/review.ts`. */
	AutomodReviewMenu: '20261218-wolfstar-automod-review-menu'
} as const;

/**
 * Whether an experiment is on for a server, from the snapshot of Ring in memory. It is not when Ring is not set up,
 * has not answered yet, or does not know the experiment.
 *
 * @remarks
 *
 * The experiment decides if a server can use the feature, the setting of the server decides if it does: both have to
 * be on, see {@linkcode usesComponentsLayout}.
 *
 * @param key - The key of the experiment, one of {@linkcode ExperimentKeys}.
 * @param guildId - The ID of the server.
 */
export function isExperimentEligible(key: string, guildId: string): boolean {
	return container.experiments?.isEligible(key, 'guild', guildId) ?? false;
}

/**
 * Whether the logs of the events of a server use the components layout: the server turned `logs.components-layout`
 * on, and the experiment is on for it.
 *
 * @param settings - The settings of the server.
 * @param guildId - The ID of the server.
 */
export function usesComponentsLayout(settings: { logsComponentsLayout: boolean }, guildId: string): boolean {
	return settings.logsComponentsLayout && isExperimentEligible(ExperimentKeys.LogsComponentsLayout, guildId);
}

/**
 * Whether the logs of the auto-moderation rules of a server carry the review menu: the experiment is on for it. The menu
 * has no setting of its own, since Discord still marks its components as unstable and Ring can turn it off at once.
 *
 * @param guildId - The ID of the server.
 */
export function usesAutomodReviewMenu(guildId: string): boolean {
	return isExperimentEligible(ExperimentKeys.AutomodReviewMenu, guildId);
}
