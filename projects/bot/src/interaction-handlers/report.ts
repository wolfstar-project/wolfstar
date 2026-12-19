import { readSettings } from '#lib/database';
import { quoteLines } from '#lib/moderation/common/wording';
import { decodeReportId, isReportModerationVerb, type ReportAction } from '#lib/moderation/reports/ids';
import { takePendingReport } from '#lib/moderation/reports/pending';
import {
	closeReport,
	getReportDismissOptions,
	renderReportActionModal,
	renderReportDismissModal,
	ReportActionInputId,
	ReportDurationInputId,
	ReportOptions,
	ReportOptionsInputId,
	ReportReasonInputId,
	ReportStaffNoteInputId
} from '#lib/moderation/reports/render';
import { dismissReport, takeReportAction, type ReportReviewOutcome } from '#lib/moderation/reports/review';
import { submitReportOutcome } from '#lib/moderation/reports/submit';
import { renderCaseList } from '#lib/structures/case-menu';
import { CommandPermissionLevel, hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { createTranslator, type Translator } from '#lib/structures/commands/utils';
import { getModalValue, getModalValues } from 'wolfstar-shared';
import { getModeration, readTimeFormat } from '#utils/functions';
import { renderStatus } from '#utils/status';
import { InteractionHandler, ModalSubmitInteraction, container } from '@wolfstar/http-framework';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { getSupportedUserLanguageT, type AnyNamespace, type TFunction } from '@wolfstar/plugin-i18next';
import { PermissionFlagsBits, type APIMessageTopLevelComponent, type Snowflake } from 'discord-api-types/v10';
import { fetchReport, type Report } from 'wolfstar-database';

type ModalInteraction = InteractionHandler.ModalInteraction;
type ComponentInteraction = Exclude<InteractionHandler.Interaction, ModalInteraction>;

/**
 * Handles the modal a member writes the reason of a report in, and the buttons and the modals the moderators act on a
 * report with, see `lib/moderation/reports`.
 *
 * @remarks
 *
 * A component only carries the ID of its report, which is read from the database, so there is no state to keep between
 * the clicks. Whoever acts on a report needs the moderator level every time, and the moderation actions go through the
 * same checks and the same `ModerationAction` as the moderation commands, so they are logged as cases. A report is
 * closed in the database before its action is taken, so two moderators cannot act on it at once.
 */
export class UserInteractionHandler extends InteractionHandler {
	public override async run(interaction: InteractionHandler.Interaction, content: unknown) {
		const { guildId } = interaction;
		const action = decodeReportId(content);
		if (action === null || guildId === undefined) return interaction.reply(renderStatus('error', getDefaultExpiredReply()));

		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const fail = (message: string) => interaction.reply(renderStatus('error', message));
		const isModal = interaction instanceof ModalSubmitInteraction;

		if (action.verb === 'new') {
			if (!isModal) return fail(getDefaultExpiredReply());
			return this.submit(interaction as ModalInteraction, guildId, action, t);
		}

		// Discord does not gate the components of a report, so without moderator roles the member needs the permission
		// `/reports` is registered with, rather than nothing:
		if (
			interaction.member === undefined ||
			!(await hasCommandPermissionLevel(
				{ guildId, member: interaction.member },
				CommandPermissionLevel.Moderator,
				PermissionFlagsBits.ModerateMembers
			))
		) {
			return fail(t('preconditions:moderator', { command: { name: this.name } }));
		}

		// The history is of the member, so it is listed for a closed report too:
		if (action.verb === 'history' && !isModal) return this.history(interaction as ComponentInteraction, guildId, action.id);

		const report = await fetchReport(container.prisma.orm, guildId, action.id);
		if (report === null) return fail(getDefaultExpiredReply());
		if (report.status !== 'Open') return interaction.reply(renderStatus('info', t('commands/report:alreadyClosed')));

		if (isModal) {
			const modal = interaction as ModalInteraction;
			if (action.verb === 'action') return this.moderate(modal, report, t);
			if (action.verb === 'dismiss') return this.dismiss(modal, report, t, getModalValues(modal.data.components, ReportOptionsInputId));
			return fail(getDefaultExpiredReply());
		}

		const component = interaction as ComponentInteraction;
		const settings = await readSettings(guildId);
		switch (action.verb) {
			case 'action':
				return component.showModal(renderReportActionModal(t, report, settings.messagesModerationDm));
			case 'dismiss': {
				const options = getReportDismissOptions(t, report, settings.reportsBlockedUsers.includes(report.reporterId));
				// With nothing else to offer, a modal would only ask to confirm:
				if (options.length === 0) return this.dismiss(component, report, t, []);
				return component.showModal(renderReportDismissModal(t, report, options));
			}
			default:
				return fail(getDefaultExpiredReply());
		}
	}

	/**
	 * Sends the report a member wrote the reason of.
	 */
	private async submit(interaction: ModalInteraction, guildId: Snowflake, action: ReportAction, t: Translator) {
		const subject = await takePendingReport(guildId, interaction.user.id, action.id, action.messageId);
		if (subject === null) return interaction.reply(renderStatus('error', t('commands/report:expired')));

		const reason = (getModalValue(interaction.data.components, ReportReasonInputId) ?? '').trim();
		const submission = await submitReportOutcome(t, guildId, interaction.user.id, subject, reason);
		return interaction.reply(renderStatus(submission.kind, submission.text));
	}

	/**
	 * Lists the cases of the reported member, in the case menu, to the moderator who asked.
	 */
	private async history(interaction: ComponentInteraction, guildId: Snowflake, reportId: string) {
		const report = await fetchReport(container.prisma.orm, guildId, reportId);
		if (report === null) return interaction.reply(renderStatus('error', getDefaultExpiredReply()));

		const moderation = await getModeration(guildId);
		const entries = await moderation.fetch({ userId: report.targetId });
		return interaction.reply(
			renderCaseList(
				{
					t: getSupportedUserLanguageT(interaction) as TFunction<AnyNamespace>,
					ownerId: interaction.user.id,
					ephemeral: true,
					timeFormat: await readTimeFormat(guildId)
				},
				{ filter: 'all', userId: report.targetId, page: 0 },
				[...entries.values()]
			)
		);
	}

	/**
	 * Takes the moderation action a moderator picked in the modal of `Take Action`, then closes the report.
	 */
	private async moderate(interaction: ModalInteraction, report: Report, t: Translator) {
		const { components } = interaction.data;
		const verb = getModalValue(components, ReportActionInputId) ?? '';
		if (!isReportModerationVerb(verb)) return interaction.reply(renderStatus('error', t('commands/report:actionMissing')));

		const options = getModalValues(components, ReportOptionsInputId);
		return this.review(interaction, t, () =>
			takeReportAction({
				report,
				moderatorId: interaction.user.id,
				verb,
				duration: getModalValue(components, ReportDurationInputId) ?? '',
				reason: getModalValue(components, ReportReasonInputId) ?? '',
				staffNote: getModalValue(components, ReportStaffNoteInputId),
				notify: options.includes(ReportOptions.Notify),
				deleteMessage: options.includes(ReportOptions.Delete),
				t
			})
		);
	}

	/**
	 * Closes the report without an action, and does what the moderator ticked.
	 */
	private dismiss(interaction: ComponentInteraction | ModalInteraction, report: Report, t: Translator, options: readonly string[]) {
		return this.review(interaction, t, () =>
			dismissReport({
				report,
				moderatorId: interaction.user.id,
				deleteMessage: options.includes(ReportOptions.Delete),
				blockReporter: options.includes(ReportOptions.Block),
				t
			})
		);
	}

	/**
	 * Runs what closes a report and shows its outcome: the message of the report gets its status, and the moderator is
	 * told what went wrong, or what they should know.
	 */
	private async review(interaction: ComponentInteraction | ModalInteraction, t: Translator, run: () => Promise<ReportReviewOutcome>) {
		const components: readonly APIMessageTopLevelComponent[] | undefined = interaction.message?.components;
		if (components === undefined) return interaction.reply(renderStatus('error', getDefaultExpiredReply()));

		// The action may take longer than Discord waits for an answer:
		const deferred = await interaction.deferUpdate();
		const outcome = await run();
		if (outcome.kind === 'closed') return interaction.followup(renderStatus('info', t('commands/report:alreadyClosed')));
		if (outcome.kind === 'refused') return interaction.followup(renderStatus('error', outcome.message));

		await deferred.update({ components: closeReport(components, outcome.status), allowed_mentions: { parse: [] } });
		const done = outcome.caseId === null ? null : t('commands/report:actionDone', { case: outcome.caseId });
		if (outcome.warnings.length > 0) {
			const text = quoteLines(outcome.warnings.join('\n'));
			return interaction.followup(renderStatus('warning', done === null ? text : `${done}\n${text}`));
		}
		return done === null ? undefined : interaction.followup(renderStatus('success', done));
	}
}
