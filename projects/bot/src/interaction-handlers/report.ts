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
	ReportNoteContentInputId,
	ReportReasonInputId,
	ReportStaffNoteInputId,
	renderReportNoteModal,
	renderReportNotes,
	renderReportTakeOverPrompt
} from '#lib/moderation/reports/render';
import { addReportNote, claimReportFor, describeReportToolFailure, releaseReportFor, reopenReportFor } from '#lib/moderation/reports/tools';
import { dismissReport, takeReportAction, withReportMessageLock, type ReportReviewOutcome } from '#lib/moderation/reports/review';
import { submitReportOutcome } from '#lib/moderation/reports/submit';
import { renderCaseList } from '#lib/structures/case-menu';
import { CommandPermissionLevel, hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { createTranslator, type Translator } from '#lib/structures/commands/utils';
import { getModalValue, getModalValues } from 'wolfstar-shared';
import { getModeration, readTimeFormat } from '#utils/functions';
import { renderStatus, renderStatusUpdate } from '#utils/status';
import { InteractionHandler, ModalSubmitInteraction, container } from '@wolfstar/http-framework';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { getSupportedUserLanguageT, type AnyNamespace, type TFunction } from '@wolfstar/plugin-i18next';
import { PermissionFlagsBits, type APIMessage, type APIMessageTopLevelComponent, type Snowflake } from 'discord-api-types/v10';
import { fetchReport, fetchReportNotes, MaximumReportNoteLength, type Report } from 'wolfstar-database';

type ModalInteraction = InteractionHandler.ModalInteraction;
type ComponentInteraction = Exclude<InteractionHandler.Interaction, ModalInteraction>;

/**
 * The verbs of the components of a report that are its tools, see {@linkcode UserInteractionHandler.tool}.
 */
const ReportToolVerbs = new Set<ReportAction['verb']>(['claim', 'takeOver', 'note', 'notes', 'reopen']);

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

		// The notes and opening a dismissed report again are for a closed report too:
		if (isModal && action.verb === 'note') return this.note(interaction as ModalInteraction, report, t);
		if (!isModal && ReportToolVerbs.has(action.verb)) return this.tool(interaction as ComponentInteraction, report, action, t);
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
	 * Runs a tool of a report: claiming it or releasing it, taking the claim over, opening the modal of a note, listing
	 * the notes, and opening a dismissed report again. The tools of `lib/moderation/reports/tools.ts` write what changes
	 * in the message of the report, and the moderator is told the outcome.
	 */
	private async tool(interaction: ComponentInteraction, report: Report, action: ReportAction, t: Translator) {
		switch (action.verb) {
			case 'note':
				return interaction.showModal(renderReportNoteModal(t, report));
			case 'notes': {
				const notes = await fetchReportNotes(container.prisma.orm, report.guildId, report.id);
				return interaction.reply(renderReportNotes(t, report, notes, await readTimeFormat(report.guildId)));
			}
			case 'claim': {
				const moderatorId = interaction.user.id;
				// Who holds the claim releases it, and another moderator is asked before taking it over:
				if (report.status === 'Open' && report.claimedBy !== null && report.claimedBy !== moderatorId) {
					return interaction.reply(renderReportTakeOverPrompt(t, report, await readTimeFormat(report.guildId)));
				}

				await interaction.deferUpdate();
				const release = report.claimedBy === moderatorId;
				const outcome = release
					? await releaseReportFor({ report, moderatorId, isAdministrator: async () => false })
					: await claimReportFor({ report, moderatorId, takeOverFrom: null });
				return interaction.followup(
					outcome.kind === 'done'
						? renderStatus('success', t(release ? 'commands/report:released' : 'commands/report:claimed', { id: report.id }))
						: renderStatus('error', describeReportToolFailure(t, outcome.failure))
				);
			}
			case 'takeOver': {
				// The prompt is the message of this button, so it is replaced with the outcome:
				const deferred = await interaction.deferUpdate();
				const outcome = await claimReportFor({
					report,
					moderatorId: interaction.user.id,
					takeOverFrom: action.messageId
				});
				return deferred.update(
					outcome.kind === 'done'
						? renderStatusUpdate('success', t('commands/report:claimed', { id: report.id }))
						: renderStatusUpdate('error', describeReportToolFailure(t, outcome.failure))
				);
			}
			case 'reopen': {
				await interaction.deferUpdate();
				const outcome = await reopenReportFor({ report, moderatorId: interaction.user.id });
				return interaction.followup(
					outcome.kind === 'done'
						? renderStatus('success', t('commands/report:reopened', { id: report.id }))
						: renderStatus('error', describeReportToolFailure(t, outcome.failure))
				);
			}
			default:
				return interaction.reply(renderStatus('error', getDefaultExpiredReply()));
		}
	}

	/**
	 * Writes the note a moderator wrote in the modal of `Add note`.
	 */
	private async note(interaction: ModalInteraction, report: Report, t: Translator) {
		const content = (getModalValue(interaction.data.components, ReportNoteContentInputId) ?? '').trim();
		if (content.length === 0) return interaction.reply(renderStatus('error', t('commands/report:noteEmpty')));

		await interaction.deferUpdate();
		const outcome = await addReportNote({ report, authorId: interaction.user.id, content: content.slice(0, MaximumReportNoteLength) });
		return interaction.followup(
			outcome.kind === 'done'
				? renderStatus('success', t('commands/report:noteAdded', { id: report.id }))
				: renderStatus('error', describeReportToolFailure(t, outcome.failure))
		);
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
		return this.review(interaction, report, t, () =>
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
		return this.review(interaction, report, t, () =>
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
	private async review(
		interaction: ComponentInteraction | ModalInteraction,
		report: Report,
		t: Translator,
		run: () => Promise<ReportReviewOutcome>
	) {
		const { message } = interaction;
		if (message === undefined) return interaction.reply(renderStatus('error', getDefaultExpiredReply()));

		// The action may take longer than Discord waits for an answer:
		const deferred = await interaction.deferUpdate();
		const outcome = await run();
		if (outcome.kind === 'closed') return interaction.followup(renderStatus('info', t('commands/report:alreadyClosed')));
		if (outcome.kind === 'refused') return interaction.followup(renderStatus('error', outcome.message));

		// The message is read again under its lock: a note or a claim may have rendered it since the click.
		await withReportMessageLock(report, async () => {
			const components = await this.readMessageComponents(message);
			await deferred.update({ components: closeReport(components, outcome.status, outcome.menu), allowed_mentions: { parse: [] } });
		});
		const done = outcome.caseId === null ? null : t('commands/report:actionDone', { case: outcome.caseId });
		if (outcome.warnings.length > 0) {
			const text = quoteLines(outcome.warnings.join('\n'));
			return interaction.followup(renderStatus('warning', done === null ? text : `${done}\n${text}`));
		}
		return done === null ? undefined : interaction.followup(renderStatus('success', done));
	}

	/**
	 * The components of the message of a report as Discord has them now, or as the interaction carried them when it
	 * cannot be read.
	 */
	private async readMessageComponents(message: APIMessage): Promise<ReadonlyArray<APIMessageTopLevelComponent>> {
		const current = await container.gatewayClient.api.channels.getMessage(message.channel_id, message.id).catch((error: unknown) => {
			container.logger.debug(`[REPORTS] Could not read the message ${message.id} again, closing it as it was clicked:`, error);
			return message;
		});
		return (current.components ?? []) as ReadonlyArray<APIMessageTopLevelComponent>;
	}
}
