import { fetchUserReportEnabled, readSettings, writeSettings } from '#lib/database';
import type { ModerationManager } from '#lib/moderation';
import { getAction } from '#lib/moderation/actions';
import type { ModerationAction } from '#lib/moderation/actions/base/ModerationAction';
import { addCaseDetails } from '#lib/moderation/caseEdits';
import { checkTargetCanBeModerated } from '#lib/moderation/common/checks';
import type { DirectMessageFailure } from '#lib/moderation/common/directMessage';
import { describeDirectMessageFailure, quoteLines } from '#lib/moderation/common/wording';
import { deleteMarkedMessage } from '#lib/moderation/logs/ownDeletes';
import { decodeReportId, isReportModerationVerb, type ReportAction, type ReportModerationVerb } from '#lib/moderation/reports/ids';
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
import { fetchGuildTranslator, notifyReporter, submitReportOutcome } from '#lib/moderation/reports/submit';
import { renderCaseList } from '#lib/structures/case-menu';
import { CommandPermissionLevel, hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { createTranslator, type TranslationKey, type Translator } from '#lib/structures/commands/utils';
import { resolveOnErrorCodes } from '#common';
import { getModalValue, getModalValues } from 'wolfstar-shared';
import { getModeration, readTimeFormat } from '#utils/functions';
import { TypeVariation } from '#utils/moderationConstants';
import { resolveTimeSpan } from '#utils/resolvers';
import { renderStatus, type StatusKind } from '#utils/status';
import { userMention } from '@discordjs/formatters';
import { isNullishOrEmpty } from '@sapphire/utilities';
import { InteractionHandler, ModalSubmitInteraction, UserError, container } from '@wolfstar/http-framework';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { getSupportedUserLanguageT, type AnyNamespace, type TFunction } from '@wolfstar/plugin-i18next';
import { PermissionFlagsBits, RESTJSONErrorCodes, type APIMessageTopLevelComponent, type Snowflake } from 'discord-api-types/v10';
import { closeReport as closeStoredReport, fetchReport, reopenReport, setReportCase, type Report } from 'wolfstar-database';

type ModalInteraction = InteractionHandler.ModalInteraction;
type ComponentInteraction = Exclude<InteractionHandler.Interaction, ModalInteraction>;

const ModerationTypes = {
	warn: TypeVariation.Warning,
	timeout: TypeVariation.Timeout,
	kick: TypeVariation.Kick,
	note: TypeVariation.Note,
	mute: TypeVariation.Mute,
	softban: TypeVariation.Softban,
	ban: TypeVariation.Ban
} as const satisfies Record<ReportModerationVerb, TypeVariation>;

const StatusKeys = {
	warn: 'commands/report:statusWarn',
	timeout: 'commands/report:statusTimeout',
	kick: 'commands/report:statusKick',
	note: 'commands/report:statusNote',
	mute: 'commands/report:statusMute',
	softban: 'commands/report:statusSoftban',
	ban: 'commands/report:statusBan'
} as const satisfies Record<ReportModerationVerb, TranslationKey>;

/**
 * The actions that do not need the reported user to still be a member of the guild.
 */
const ActionsWithoutMember: readonly ReportModerationVerb[] = ['softban', 'ban'];

/**
 * How long a timeout taken from a report lasts when the moderator leaves its duration empty.
 */
const DefaultTimeoutDuration = '1h';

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
		const { message } = interaction;
		if (message === undefined) return interaction.reply(renderStatus('error', getDefaultExpiredReply()));

		const verb = getModalValue(interaction.data.components, ReportActionInputId) ?? '';
		if (!isReportModerationVerb(verb)) return interaction.reply(renderStatus('error', t('commands/report:actionMissing')));
		const options = getModalValues(interaction.data.components, ReportOptionsInputId);

		// The action may take longer than Discord waits for an answer:
		const deferred = await interaction.deferUpdate();
		const followup = (kind: StatusKind, content: string) => interaction.followup(renderStatus(kind, content));

		// The report is closed first, so another moderator who confirms an action meanwhile is told it is closed:
		const { prisma } = container;
		const closed = await closeStoredReport(prisma, report.guildId, report.id, {
			status: 'Actioned',
			action: verb,
			caseId: null,
			moderatorId: interaction.user.id
		});
		if (!closed) return followup('info', t('commands/report:alreadyClosed'));

		let entry: ModerationManager.Entry;
		let directMessageFailure: DirectMessageFailure | null;
		try {
			({ entry, directMessageFailure } = await this.applyAction(interaction, report, verb, options.includes(ReportOptions.Notify), t));
		} catch (error) {
			await reopenReport(prisma, report.guildId, report.id);
			// The checks and the actions throw the translated reason, or an error that holds its key:
			if (typeof error === 'string') return followup('error', error);
			if (error instanceof UserError) {
				return followup('error', t(error.identifier as TranslationKey, error.context as Record<string, unknown>));
			}

			this.container.logger.error('[Reports] Could not take a moderation action from a report:', error);
			return followup('error', t('commands/report:actionFailed'));
		}

		await setReportCase(prisma, report.guildId, report.id, entry.id);
		const warnings = await addCaseDetails(entry, { staffNote: getModalValue(interaction.data.components, ReportStaffNoteInputId) }, t);
		const guildT = await fetchGuildTranslator(report.guildId);
		const lines = [guildT(StatusKeys[verb], { moderator: userMention(interaction.user.id), case: entry.id })];
		if (options.includes(ReportOptions.Delete)) {
			if (await this.deleteMessage(report, interaction.user.id)) lines.push(guildT('commands/report:statusMessageDeleted'));
			else warnings.push(t('commands/report:deleteFailed'));
		}

		await deferred.update({ components: closeReport(message.components ?? [], lines.join('\n')), allowed_mentions: { parse: [] } });
		await notifyReporter(report, 'Actioned', verb);

		// The case is made whether or not the member could be told, which the moderator who confirmed it is told:
		if (directMessageFailure !== null) warnings.unshift(describeDirectMessageFailure(t, directMessageFailure));
		const done = t('commands/report:actionDone', { case: entry.id });
		if (warnings.length === 0) return followup('success', done);
		return followup('warning', `${done}\n${quoteLines(warnings.join('\n'))}`);
	}

	/**
	 * Runs the checks of the moderation commands and applies the action.
	 *
	 * @returns The case that was created, and why the member could not be sent the direct message, if so.
	 * @throws The translated reason the action cannot be taken.
	 */
	private async applyAction(interaction: ModalInteraction, report: Report, verb: ReportModerationVerb, notify: boolean, t: Translator) {
		const { gatewayClient } = container;
		const moderationAction = getAction(ModerationTypes[verb]);

		// A note is its reason, so it cannot be empty:
		const reason = (getModalValue(interaction.data.components, ReportReasonInputId) ?? '').trim();
		if (verb === 'note' && isNullishOrEmpty(reason)) throw t('commands/report:noteRequired');

		let duration: number | null = null;
		let parameter = (getModalValue(interaction.data.components, ReportDurationInputId) ?? '').trim();
		if (parameter.length === 0 && verb === 'timeout') parameter = DefaultTimeoutDuration;
		// A duration is only read for an action that can be undone when it ends, the others have none:
		if (parameter.length > 0 && (moderationAction.durationRequired || moderationAction.isUndoActionAvailable)) {
			const limits = { minimum: moderationAction.minimumDuration, maximum: moderationAction.maximumDuration };
			duration = resolveTimeSpan(parameter, limits).match({
				ok: (value) => value,
				err: (key) => {
					throw t(key as TranslationKey, { parameter, ...limits });
				}
			});
		}

		const guild = await gatewayClient.guilds.fetch(report.guildId);
		await checkTargetCanBeModerated({
			t,
			guild,
			targetId: report.targetId,
			moderatorId: interaction.user.id,
			requiredMember: !ActionsWithoutMember.includes(verb)
		});

		if (await moderationAction.isActive(guild, report.targetId, undefined as never)) throw t('moderation:actionIsActive');

		const [target, moderator] = await Promise.all([gatewayClient.users.fetch(report.targetId), gatewayClient.users.fetch(interaction.user.id)]);
		const settings = await readSettings(report.guildId);
		const data: ModerationAction.Data = {
			moderator: settings.messagesModeratorNameDisplay ? moderator : null,
			// The moderator decides in the modal, the member still decides in `/settings user`:
			sendDirectMessage: notify && moderationAction.isDirectMessageAvailable && (await fetchUserReportEnabled(target.id))
		};
		const entry = await moderationAction.apply(
			guild,
			{ user: target, moderator, reason: isNullishOrEmpty(reason) ? null : reason, duration },
			data
		);
		return { entry, directMessageFailure: data.directMessageFailure ?? null };
	}

	/**
	 * Deletes the reported message, marked as a deletion of the report the moderator asked for.
	 *
	 * @returns Whether it is gone, which a message that was already gone is.
	 */
	private async deleteMessage(report: Report, moderatorId: Snowflake): Promise<boolean> {
		if (report.channelId === null || report.messageId === null) return false;
		try {
			await resolveOnErrorCodes(
				deleteMarkedMessage(report.channelId, report.messageId, { kind: 'report', moderatorId }),
				RESTJSONErrorCodes.UnknownMessage,
				RESTJSONErrorCodes.UnknownChannel
			);
			return true;
		} catch (error) {
			this.container.logger.debug(`[REPORTS] Could not delete the message of the report ${report.id}:`, error);
			return false;
		}
	}

	/**
	 * Closes the report without an action, and does what the moderator ticked: deletes the reported message, blocks who
	 * made the report. Blocking is how the moderators stop who abuses of the reports when they are anonymous: the member
	 * is blocked without being named.
	 */
	private async dismiss(interaction: ComponentInteraction | ModalInteraction, report: Report, t: Translator, options: readonly string[]) {
		const components: readonly APIMessageTopLevelComponent[] | undefined = interaction.message?.components;
		if (components === undefined) return interaction.reply(renderStatus('error', getDefaultExpiredReply()));

		const closed = await closeStoredReport(container.prisma, report.guildId, report.id, {
			status: 'Dismissed',
			action: null,
			caseId: null,
			moderatorId: interaction.user.id
		});
		if (!closed) return interaction.reply(renderStatus('info', t('commands/report:alreadyClosed')));

		const deferred = await interaction.deferUpdate();
		const guildT = await fetchGuildTranslator(report.guildId);
		const lines = [guildT('commands/report:statusDismissed', { moderator: userMention(interaction.user.id) })];
		const warnings: string[] = [];
		if (options.includes(ReportOptions.Delete)) {
			if (await this.deleteMessage(report, interaction.user.id)) lines.push(guildT('commands/report:statusMessageDeleted'));
			else warnings.push(t('commands/report:deleteFailed'));
		}
		if (options.includes(ReportOptions.Block)) {
			await writeSettings(
				report.guildId,
				(current) => ({ reportsBlockedUsers: [...new Set([...current.reportsBlockedUsers, report.reporterId])] }),
				interaction.user.id
			);
			lines.push(guildT('commands/report:statusReporterBlocked'));
		}

		await deferred.update({ components: closeReport(components, lines.join('\n')), allowed_mentions: { parse: [] } });
		await notifyReporter(report, 'Dismissed');
		if (warnings.length > 0) return interaction.followup(renderStatus('warning', warnings.join('\n')));
		return undefined;
	}
}
