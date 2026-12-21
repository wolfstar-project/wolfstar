import { readReportMessageParts, renderReport, renderReportTracking, updateReportTracking } from '#lib/moderation/reports/render';
import { withReportMessageLock } from '#lib/moderation/reports/review';
import { fetchGuildTranslator } from '#lib/moderation/reports/submit';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { readTimeFormat } from '#utils/functions';
import { withSharedLock } from '#utils/locks';
import { userMention } from '@discordjs/formatters';
import { container } from '@wolfstar/http-framework';
import type { APIMessageTopLevelComponent, Snowflake } from 'discord-api-types/v10';
import {
	claimReport,
	countReportNotes,
	createReportNote,
	deleteReportNote,
	fetchReport,
	fetchReportNote,
	MaximumReportNotes,
	releaseReportClaim,
	reopenDismissedReport
} from 'wolfstar-database';
import type { Report, ReportNote } from 'wolfstar-database';

/**
 * Why a moderator could not use a tool of a report, as the code the API answers with and the handler translates:
 *
 * - `notFound`: the report is not one of the guild.
 * - `closed`: the report is closed, so it cannot be claimed nor released.
 * - `claimed`: another moderator holds the claim, which a take over has to confirm.
 * - `notClaimed`: nobody holds the claim, so there is nothing to release.
 * - `notClaimer`: another moderator holds the claim, which only they or an administrator release.
 * - `changed`: the claim changed while the request was made, so the caller has to read the report again.
 * - `notDismissed`: only a dismissed report is opened again: an actioned one has a case it would not undo.
 * - `tooManyNotes`: the report holds `MaximumReportNotes` notes already.
 * - `noteNotFound`: the note is not one of the report.
 * - `notAuthor`: only who wrote a note or an administrator deletes it.
 */
export type ReportToolFailure =
	| { code: 'notFound' }
	| { code: 'closed' }
	| { code: 'claimed'; claimedBy: Snowflake }
	| { code: 'notClaimed' }
	| { code: 'notClaimer'; claimedBy: Snowflake }
	| { code: 'changed' }
	| { code: 'notDismissed' }
	| { code: 'tooManyNotes' }
	| { code: 'noteNotFound' }
	| { code: 'notAuthor' };

type ReportToolFailureCode = ReportToolFailure['code'];

/**
 * What became of a tool of a report: `done` with the report or the note as they are now, `refused` with why.
 */
export type ReportToolOutcome<T> = { kind: 'done'; value: T } | { kind: 'refused'; failure: ReportToolFailure };

/**
 * Who uses a tool, and whether they pass the administrator check, which is only asked when the tool needs it.
 */
export interface ReportToolActor {
	moderatorId: Snowflake;
	isAdministrator: () => Promise<boolean>;
}

const done = <T>(value: T): ReportToolOutcome<T> => ({ kind: 'done', value });
const refused = <T>(failure: ReportToolFailure): ReportToolOutcome<T> => ({ kind: 'refused', failure });

/**
 * Claims an open report for a moderator. A report another moderator holds is only taken over when the caller confirms
 * it, by naming the moderator it saw holding it: a claim that changed meanwhile is refused as `changed`, so a take over
 * confirmed from one moderator never takes the claim from another.
 *
 * @param input.takeOverFrom - Who the caller confirmed taking the claim over from, or `null` to claim a report nobody
 * holds.
 */
export async function claimReportFor(input: {
	report: Report;
	moderatorId: Snowflake;
	takeOverFrom: Snowflake | null;
}): Promise<ReportToolOutcome<Report>> {
	const { report, moderatorId, takeOverFrom } = input;
	if (report.status !== 'Open') {
		return refused({ code: 'closed' });
	}
	if (report.claimedBy === moderatorId) {
		return done(report);
	}
	if (takeOverFrom === null && report.claimedBy !== null) {
		return refused({ code: 'claimed', claimedBy: report.claimedBy });
	}
	if (takeOverFrom !== report.claimedBy) {
		return refused({ code: 'changed' });
	}

	if (!(await claimReport(container.prisma, report.guildId, report.id, moderatorId, report.claimedBy))) {
		return explainMiss(report);
	}

	container.logger.debug(
		`[REPORTS] ${moderatorId} claimed the report ${report.id} of ${report.guildId}${report.claimedBy === null ? '' : ` from ${report.claimedBy}`}`
	);
	return refreshAfterWrite(report);
}

/**
 * Releases the claim of an open report, for who holds it or an administrator. A closed report keeps its claim, as a
 * record of who handled it.
 */
export async function releaseReportFor(input: { report: Report } & ReportToolActor): Promise<ReportToolOutcome<Report>> {
	const { report, moderatorId } = input;
	if (report.status !== 'Open') {
		return refused({ code: 'closed' });
	}
	if (report.claimedBy === null) {
		return refused({ code: 'notClaimed' });
	}
	if (report.claimedBy !== moderatorId && !(await input.isAdministrator())) {
		return refused({ code: 'notClaimer', claimedBy: report.claimedBy });
	}

	if (!(await releaseReportClaim(container.prisma, report.guildId, report.id, report.claimedBy))) {
		return explainMiss(report);
	}

	container.logger.debug(`[REPORTS] ${moderatorId} released the claim of ${report.claimedBy} on the report ${report.id} of ${report.guildId}`);
	return refreshAfterWrite(report);
}

/**
 * Opens a dismissed report again: it is open, nobody closed it, and its message has its buttons again. An actioned
 * report has a case, which this would not undo, so it is refused as `notDismissed`.
 */
export async function reopenReportFor(input: { report: Report; moderatorId: Snowflake }): Promise<ReportToolOutcome<Report>> {
	const { report, moderatorId } = input;
	if (report.status !== 'Dismissed') {
		return refused({ code: 'notDismissed' });
	}

	if (!(await reopenDismissedReport(container.prisma, report.guildId, report.id, moderatorId))) {
		// Another moderator opened it again, or the report is gone:
		const current = await fetchReport(container.prisma.orm, report.guildId, report.id);
		return refused({ code: current === null ? 'notFound' : 'notDismissed' });
	}

	container.logger.debug(`[REPORTS] ${moderatorId} opened the dismissed report ${report.id} of ${report.guildId} again`);
	return refreshAfterWrite(report);
}

/**
 * Writes a note on a report, open or closed, and counts it in its message.
 *
 * @param input.content - The note, which the caller read with `MaximumReportNoteLength` characters at most.
 */
export async function addReportNote(input: { report: Report; authorId: Snowflake; content: string }): Promise<ReportToolOutcome<ReportNote>> {
	const { report, authorId } = input;
	// The cap is counted then written, so two notes written at once on a full report would both pass it without the lock:
	const outcome = await withSharedLock(`report-notes:${report.guildId}:${report.id}`, () =>
		createReportNote(container.prisma, report.guildId, report.id, authorId, input.content)
	);
	if (outcome.kind === 'notFound') {
		return refused({ code: 'notFound' });
	}
	if (outcome.kind === 'full') {
		return refused({ code: 'tooManyNotes' });
	}

	container.logger.debug(`[REPORTS] ${authorId} wrote the note ${outcome.note.id} on the report ${report.id} of ${report.guildId}`);
	await refreshReportMessage(report.guildId, report.id);
	return done(outcome.note);
}

/**
 * Deletes a note of a report, for who wrote it or an administrator.
 */
export async function removeReportNote(input: { report: Report; noteId: string } & ReportToolActor): Promise<ReportToolOutcome<ReportNote>> {
	const { report, moderatorId } = input;
	const note = await fetchReportNote(container.prisma.orm, report.guildId, report.id, input.noteId);
	if (note === null) {
		return refused({ code: 'noteNotFound' });
	}
	if (note.authorId !== moderatorId && !(await input.isAdministrator())) {
		return refused({ code: 'notAuthor' });
	}

	if (!(await deleteReportNote(container.prisma, report.guildId, report.id, note.id))) {
		return refused({ code: 'noteNotFound' });
	}

	container.logger.debug(
		`[REPORTS] ${moderatorId} deleted the note ${note.id} of ${note.authorId} on the report ${report.id} of ${report.guildId}`
	);
	await refreshReportMessage(report.guildId, report.id);
	return done(note);
}

/**
 * Renders the message of a report in `reports.channel` again, from what the database holds now: an open report is
 * rendered whole, with its buttons, the role it mentioned and the avatar it showed; a closed one keeps its status, which
 * only its message holds, and gets the line of who claimed it and how many notes it has again.
 *
 * @remarks A report sent before its message was kept has none, and a message that is gone is left alone: the change is
 * in the database either way, and the dashboard reads it there. The report and the message are read under the lock of
 * the message, which a close takes too, so a render from a report that was open never lands after its close.
 */
function refreshReportMessage(guildId: Snowflake, reportId: string): Promise<void> {
	return withReportMessageLock({ guildId, id: reportId }, () => renderReportMessageAgain(guildId, reportId));
}

async function renderReportMessageAgain(guildId: Snowflake, reportId: string): Promise<void> {
	const report = await fetchReport(container.prisma.orm, guildId, reportId);
	if (report === null || report.logChannelId === null || report.logMessageId === null) {
		return;
	}

	const [t, timeFormat, noteCount] = await Promise.all([
		fetchGuildTranslator(guildId),
		readTimeFormat(guildId),
		countReportNotes(container.prisma.orm, guildId, reportId)
	]);

	const { api } = container.gatewayClient;
	try {
		const message = await api.channels.getMessage(report.logChannelId, report.logMessageId);
		const current = (message.components ?? []) as Array<APIMessageTopLevelComponent>;
		const parts = readReportMessageParts(current);
		const components =
			report.status === 'Open'
				? renderReport(t, report, parts.roleId, { avatarUrl: parts.avatarUrl, timeFormat, noteCount }).components
				: updateReportTracking(current, renderReportTracking(t, report, noteCount, timeFormat));
		// Editing the message pings nobody again, the role included:
		await api.channels.editMessage(report.logChannelId, report.logMessageId, { components, allowed_mentions: { parse: [] } });
	} catch (error) {
		container.logger.debug(`[REPORTS] Could not update the message of the report ${report.id}:`, error);
	}
}

/**
 * Reads the report again after a write, renders its message again, and answers with it.
 */
async function refreshAfterWrite(report: Report): Promise<ReportToolOutcome<Report>> {
	await refreshReportMessage(report.guildId, report.id);
	const current = await fetchReport(container.prisma.orm, report.guildId, report.id);
	return current === null ? refused({ code: 'notFound' }) : done(current);
}

/**
 * Says why a conditional write of a claim changed nothing: the report is gone, it was closed, or its claim changed.
 */
async function explainMiss(report: Report): Promise<ReportToolOutcome<Report>> {
	const current = await fetchReport(container.prisma.orm, report.guildId, report.id);
	if (current === null) {
		return refused({ code: 'notFound' });
	}
	return refused({ code: current.status === 'Open' ? 'changed' : 'closed' });
}

/**
 * The text a moderator who used a tool of a report in Discord is told for each refusal.
 */
const ReportToolFailureKeys = {
	notFound: 'commands/report:toolNotFound',
	closed: 'commands/report:alreadyClosed',
	claimed: 'commands/report:toolClaimed',
	notClaimed: 'commands/report:toolNotClaimed',
	notClaimer: 'commands/report:toolNotClaimer',
	changed: 'commands/report:toolChanged',
	notDismissed: 'commands/report:toolNotDismissed',
	tooManyNotes: 'commands/report:toolTooManyNotes',
	noteNotFound: 'commands/report:toolNoteNotFound',
	notAuthor: 'commands/report:toolNotAuthor'
} as const satisfies Record<ReportToolFailureCode, TranslationKey>;

/**
 * Says why a tool of a report was refused, in the language of the moderator.
 */
export function describeReportToolFailure(t: Translator, failure: ReportToolFailure): string {
	const moderator = 'claimedBy' in failure ? userMention(failure.claimedBy) : '';
	return t(ReportToolFailureKeys[failure.code], { moderator, count: MaximumReportNotes });
}
