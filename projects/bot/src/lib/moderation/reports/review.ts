import { fetchUserReportEnabled, readSettings, writeSettings } from '#lib/database';
import type { ModerationManager } from '#lib/moderation';
import { getAction } from '#lib/moderation/actions';
import type { ModerationAction } from '#lib/moderation/actions/base/ModerationAction';
import { addCaseDetails } from '#lib/moderation/caseEdits';
import { checkTargetCanBeModerated } from '#lib/moderation/common/checks';
import { describeDirectMessageFailure } from '#lib/moderation/common/wording';
import { deleteMarkedMessage } from '#lib/moderation/logs/ownDeletes';
import type { ReportModerationVerb } from '#lib/moderation/reports/ids';
import { closeReport as closeReportMessage, getReportMenu } from '#lib/moderation/reports/render';
import { fetchGuildTranslator, notifyReporter } from '#lib/moderation/reports/submit';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { resolveOnErrorCodes } from '#common';
import { TypeVariation } from '#utils/moderationConstants';
import { resolveTimeSpan } from '#utils/resolvers';
import { withSharedLock } from '#utils/locks';
import { getWebsiteUrl } from '#utils/website';
import { hyperlink, userMention } from '@discordjs/formatters';
import { isNullishOrEmpty } from '@sapphire/utilities';
import { container, UserError } from '@wolfstar/http-framework';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';
import type { APIMessageTopLevelComponent, APIOverflowMenuComponent, Snowflake } from 'discord-api-types/v10';
import { closeReport as closeStoredReport, reopenReport, setReportCase } from 'wolfstar-database';
import type { Report } from 'wolfstar-database';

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
	warn: 'commands/report:statusWarned',
	timeout: 'commands/report:statusTimedOut',
	kick: 'commands/report:statusKicked',
	note: 'commands/report:statusNoted',
	mute: 'commands/report:statusMuted',
	softban: 'commands/report:statusSoftbanned',
	ban: 'commands/report:statusBanned'
} as const satisfies Record<ReportModerationVerb, TranslationKey>;

/**
 * The actions that do not need the reported user to still be a member of the guild.
 */
const ActionsWithoutMember: ReadonlyArray<ReportModerationVerb> = ['softban', 'ban'];

/**
 * How long a timeout taken from a report lasts when the moderator leaves its duration empty.
 */
const DefaultTimeoutDuration = '1h';

/**
 * What a moderator decided for a report, from its modal in Discord or from the dashboard.
 */
export interface ReportActionInput {
	report: Report;
	moderatorId: Snowflake;
	verb: ReportModerationVerb;
	/** As a moderator writes it, `1h`; empty for none. */
	duration: string;
	/** The reason of the case, empty for none; for a note it is the note. */
	reason: string;
	staffNote: string | null;
	/** Whether the member is told in a direct message, which they can still turn off in `/settings user`. */
	notify: boolean;
	/** Whether the reported message is deleted too. */
	deleteMessage: boolean;
	/** The language of the moderator, which the refusals and the warnings are written in. */
	t: Translator;
}

/**
 * What became of an action on a report: `closed` when another moderator closed it first, `refused` with why when the
 * action could not be taken (the report is open again), `done` with the case, the status line of the report in the
 * language of the guild, the menu the closed report keeps, and what the moderator should know.
 */
export type ReportReviewOutcome =
	| { kind: 'closed' }
	| { kind: 'refused'; message: string }
	| { kind: 'done'; caseId: number | null; status: string; menu: APIOverflowMenuComponent; warnings: Array<string> };

/**
 * Takes the action a moderator picked on a report and closes it, as the modal of `Take Action` and the dashboard do.
 *
 * @remarks The report is closed first, so another moderator who acts meanwhile is told it is closed, and opened again
 * when the action cannot be taken. The action goes through the checks and the `ModerationAction` of the commands, so it
 * is a case like theirs. The message of the report is left to the caller, which has it at hand in Discord, see
 * {@linkcode closeReportLogMessage} for the dashboard.
 */
export async function takeReportAction(input: ReportActionInput): Promise<ReportReviewOutcome> {
	const { report, moderatorId, verb, t } = input;
	const { prisma } = container;
	const closed = await closeStoredReport(prisma, report.guildId, report.id, { status: 'Actioned', action: verb, caseId: null, moderatorId });
	if (!closed) {
		return { kind: 'closed' };
	}

	let entry: ModerationManager.Entry;
	let directMessageFailure: ModerationAction.Data['directMessageFailure'];
	try {
		({ entry, directMessageFailure } = await applyReportAction(input));
	} catch (error) {
		await reopenReport(prisma, report.guildId, report.id);
		// The checks and the actions throw the translated reason, or an error that holds its key:
		if (typeof error === 'string') {
			return { kind: 'refused', message: error };
		}
		if (error instanceof UserError) {
			return { kind: 'refused', message: t(error.identifier as TranslationKey, error.context as never) };
		}

		container.logger.error('[REPORTS] Could not take a moderation action from a report:', error);
		return { kind: 'refused', message: t('commands/report:actionFailed') };
	}

	await setReportCase(prisma, report.guildId, report.id, entry.id);
	const warnings = await addCaseDetails(entry, { staffNote: input.staffNote }, t);
	// The case is made whether or not the member could be told, which the moderator is told:
	if (directMessageFailure) {
		warnings.unshift(describeDirectMessageFailure(t, directMessageFailure));
	}

	const guildT = await fetchGuildTranslator(report.guildId);
	const lines = [guildT(StatusKeys[verb], { moderator: userMention(moderatorId), case: getReportCaseLink(guildT, report.guildId, entry) })];
	await deleteReportedMessage(input, lines, warnings, guildT);

	await notifyReporter(report, 'Actioned', verb);
	return { kind: 'done', caseId: entry.id, status: lines.join('\n'), menu: getReportMenu(guildT, { id: report.id, status: 'Actioned' }), warnings };
}

/**
 * What a moderator asked when dismissing a report.
 */
export interface ReportDismissInput {
	report: Report;
	moderatorId: Snowflake;
	deleteMessage: boolean;
	/** Whether who made the report is blocked from making more, how the moderators stop who abuses the anonymous ones. */
	blockReporter: boolean;
	t: Translator;
}

/**
 * Closes a report with no action, and deletes its message and blocks who made it when the moderator asked.
 */
export async function dismissReport(input: ReportDismissInput): Promise<ReportReviewOutcome> {
	const { report, moderatorId } = input;
	const closed = await closeStoredReport(container.prisma, report.guildId, report.id, {
		status: 'Dismissed',
		action: null,
		caseId: null,
		moderatorId
	});
	if (!closed) {
		return { kind: 'closed' };
	}

	const guildT = await fetchGuildTranslator(report.guildId);
	const lines = [guildT('commands/report:statusDismissed', { moderator: userMention(moderatorId) })];
	const warnings: Array<string> = [];
	await deleteReportedMessage(input, lines, warnings, guildT);
	if (input.blockReporter) {
		await writeSettings(
			report.guildId,
			(current) => ({ reportsBlockedUsers: [...new Set([...current.reportsBlockedUsers, report.reporterId])] }),
			moderatorId
		);
		lines.push(guildT('commands/report:statusReporterBlocked'));
	}

	await notifyReporter(report, 'Dismissed');
	return { kind: 'done', caseId: null, status: lines.join('\n'), menu: getReportMenu(guildT, { id: report.id, status: 'Dismissed' }), warnings };
}

/**
 * Closes the message of a report in `reports.channel` when it was acted on from the dashboard: its buttons go and the
 * status is written under it, as a click in Discord does.
 *
 * @remarks A report sent before its message was kept has none, and a message that is gone is left alone: the report is
 * closed in the database either way, and a click on a button left behind is told it is closed.
 */
export async function closeReportLogMessage(report: Report, status: string, menu: APIOverflowMenuComponent): Promise<void> {
	const { logChannelId, logMessageId } = report;
	if (logChannelId === null || logMessageId === null) {
		return;
	}

	await withReportMessageLock(report, async () => {
		const { api } = container.gatewayClient;
		try {
			const message = await api.channels.getMessage(logChannelId, logMessageId);
			const components = (message.components ?? []) as Array<APIMessageTopLevelComponent>;
			await api.channels.editMessage(logChannelId, logMessageId, {
				components: closeReportMessage(components, status, menu),
				allowed_mentions: { parse: [] }
			});
		} catch (error) {
			container.logger.debug(`[REPORTS] Could not close the message of the report ${report.id}:`, error);
		}
	});
}

/**
 * Runs what edits the message of a report in `reports.channel` under one lock every process respects, so a close and
 * a render of its tools never interleave. Each reads the message, and the report, inside it: an edit made from a read
 * of an open report cannot land after the close and take its status line away.
 */
export function withReportMessageLock<T>(report: Pick<Report, 'guildId' | 'id'>, callback: () => Promise<T>): Promise<T> {
	return withSharedLock(`report-message:${report.guildId}:${report.id}`, callback);
}

/**
 * The link to a case on the dashboard, `case #12` masked, as the status of a closed report shows it.
 */
export function getReportCaseLink(t: Translator, guildId: Snowflake, entry: Pick<ModerationManager.Entry, 'id' | 'hash'>): string {
	return hyperlink(t('commands/report:statusCase', { case: entry.id }), getCaseUrl(guildId, entry.hash));
}

/**
 * The page of a case on the dashboard, by its ID, which the website opens in the cases of the guild.
 */
export function getCaseUrl(guildId: Snowflake, caseHash: string): string {
	return `${getWebsiteUrl()}/guilds/${guildId}/cases/${caseHash}`;
}

/**
 * Runs the checks of the moderation commands and applies the action.
 *
 * @throws The translated reason the action cannot be taken.
 */
async function applyReportAction(input: ReportActionInput) {
	const { report, verb, t } = input;
	const { gatewayClient } = container;
	const moderationAction = getAction(ModerationTypes[verb]);

	// A note is its reason, so it cannot be empty:
	const reason = input.reason.trim();
	if (verb === 'note' && isNullishOrEmpty(reason)) {
		throw t('commands/report:noteRequired');
	}

	let duration: number | null = null;
	let parameter = input.duration.trim();
	if (parameter.length === 0 && verb === 'timeout') {
		parameter = DefaultTimeoutDuration;
	}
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
		moderatorId: input.moderatorId,
		requiredMember: !ActionsWithoutMember.includes(verb)
	});

	if (await moderationAction.isActive(guild, report.targetId, undefined as never)) {
		throw t('moderation:actionIsActive');
	}

	const [target, moderator] = await Promise.all([gatewayClient.users.fetch(report.targetId), gatewayClient.users.fetch(input.moderatorId)]);
	const settings = await readSettings(report.guildId);
	const data: ModerationAction.Data = {
		moderator: settings.messagesModeratorNameDisplay ? moderator : null,
		// The moderator decides when acting, the member still decides in `/settings user`:
		sendDirectMessage: input.notify && moderationAction.isDirectMessageAvailable && (await fetchUserReportEnabled(target.id))
	};
	const entry = await moderationAction.apply(guild, { user: target, moderator, reason: isNullishOrEmpty(reason) ? null : reason, duration }, data);
	return { entry, directMessageFailure: data.directMessageFailure };
}

/**
 * Deletes the reported message when the moderator asked, marked as a deletion of the report, and says it in the status
 * or, when it could not be, in the warnings. A message that is already gone is what the moderator wanted.
 */
async function deleteReportedMessage(
	input: { report: Report; moderatorId: Snowflake; deleteMessage: boolean; t: Translator },
	lines: Array<string>,
	warnings: Array<string>,
	guildT: Translator
): Promise<void> {
	const { report } = input;
	if (!input.deleteMessage || report.channelId === null || report.messageId === null) {
		return;
	}

	try {
		await resolveOnErrorCodes(
			deleteMarkedMessage(report.channelId, report.messageId, { kind: 'report', moderatorId: input.moderatorId }),
			RESTJSONErrorCodes.UnknownMessage,
			RESTJSONErrorCodes.UnknownChannel
		);
		lines.push(guildT('commands/report:statusMessageDeleted'));
	} catch (error) {
		container.logger.debug(`[REPORTS] Could not delete the message of the report ${report.id}:`, error);
		warnings.push(input.t('commands/report:deleteFailed'));
	}
}
