import { withoutNulls } from '../lists.js';
import type { Database, Models } from '../../index.js';
import type { Snowflake } from 'discord-api-types/v10';
import { isRowId } from '../ids.js';
import { formatTimestamp, parseTimestamp } from '../time.js';
import { MaximumReportNotes } from './types.js';
import type { Report, ReportCloseData, ReportCreateData, ReportNote, ReportNoteCreateOutcome } from './types.js';

type Orm = Database['orm'];
type Row = Omit<Models.public_Report, 'guild'>;
type NoteRow = Omit<Models.public_ReportNote, 'report'>;

function toMilliseconds(value: string | null) {
	return value === null ? null : parseTimestamp(value);
}

function toReport(row: Row): Report {
	return {
		id: String(row.id),
		guildId: String(row.guildId),
		reporterId: String(row.reporterId),
		targetId: String(row.targetId),
		targetTag: row.targetTag,
		channelId: row.channelId === null ? null : String(row.channelId),
		messageId: row.messageId === null ? null : String(row.messageId),
		reason: row.reason,
		content: row.content,
		attachments: withoutNulls(row.attachments),
		anonymous: row.anonymous,
		status: row.status,
		action: row.action,
		caseId: row.caseId,
		moderatorId: row.moderatorId === null ? null : String(row.moderatorId),
		createdAt: toMilliseconds(row.createdAt)!,
		closedAt: toMilliseconds(row.closedAt),
		logChannelId: row.logChannelId === null ? null : String(row.logChannelId),
		logMessageId: row.logMessageId === null ? null : String(row.logMessageId),
		claimedBy: row.claimedBy === null ? null : String(row.claimedBy),
		claimedAt: toMilliseconds(row.claimedAt),
		reopenedBy: row.reopenedBy === null ? null : String(row.reopenedBy),
		reopenedAt: toMilliseconds(row.reopenedAt)
	};
}

function toReportNote(row: NoteRow): ReportNote {
	return {
		id: String(row.id),
		reportId: String(row.reportId),
		guildId: String(row.guildId),
		authorId: String(row.authorId),
		content: row.content,
		createdAt: parseTimestamp(row.createdAt)
	};
}

function now() {
	return formatTimestamp(Date.now()) as Row['closedAt'] & string;
}

/**
 * Creates a report, and the `Guild` row it references when the guild has none yet.
 * @param db The database to write through.
 * @param guildId The guild's ID.
 * @param data The report to create, which starts open.
 * @param language The language a `Guild` row is created with.
 */
export async function createReport(db: Database, guildId: Snowflake, data: ReportCreateData, language = 'en-US'): Promise<Report> {
	const id = BigInt(guildId);
	return db.transaction(async (tx) => {
		await tx.orm.public.Guild.upsert({ create: { id, language }, update: { id } });
		const row = await tx.orm.public.Report.create({
			guildId: id,
			reporterId: BigInt(data.reporterId),
			targetId: BigInt(data.targetId),
			targetTag: data.targetTag,
			channelId: data.channelId === null ? null : BigInt(data.channelId),
			messageId: data.messageId === null ? null : BigInt(data.messageId),
			reason: data.reason,
			content: data.content,
			attachments: data.attachments,
			anonymous: data.anonymous,
			status: 'Open'
		});
		return toReport(row);
	});
}

/**
 * Reads a report of a guild.
 * @param orm The ORM surface to read through, `db.orm` or a transaction's `tx.orm`.
 * @param guildId The guild's ID, so a report of another guild is never read.
 * @param reportId The report's ID.
 */
export async function fetchReport(orm: Orm, guildId: Snowflake, reportId: string): Promise<Report | null> {
	if (!isRowId(reportId)) return null;

	const row = await orm.public.Report.first({ id: BigInt(reportId), guildId: BigInt(guildId) });
	return row === null ? null : toReport(row);
}

/**
 * Reads the reports of a guild, newest first.
 * @param orm The ORM surface to read through.
 * @param guildId The guild's ID.
 * @param options The user the reports are about, when only theirs are wanted, and how many to read.
 */
export async function fetchReports(orm: Orm, guildId: Snowflake, options: { targetId?: Snowflake | null; limit: number }): Promise<Report[]> {
	const where = options.targetId ? { guildId: BigInt(guildId), targetId: BigInt(options.targetId) } : { guildId: BigInt(guildId) };
	const rows = await orm.public.Report.where(where)
		.orderBy((report) => report.id.desc())
		.limit(options.limit)
		.all();
	return rows.map((row) => toReport(row));
}

/**
 * Closes a report that is open.
 * @param db The database to write through.
 * @param guildId The guild's ID.
 * @param reportId The report's ID.
 * @param data What became of the report.
 * @returns Whether the report was open: `false` when it does not exist or another moderator closed it first.
 */
export async function closeReport(db: Database, guildId: Snowflake, reportId: string, data: ReportCloseData): Promise<boolean> {
	if (!isRowId(reportId)) return false;

	const count = await db.orm.public.Report.where({ id: BigInt(reportId), guildId: BigInt(guildId), status: 'Open' }).updateAndCount({
		status: data.status,
		action: data.action,
		caseId: data.caseId,
		moderatorId: BigInt(data.moderatorId),
		closedAt: now()
	});
	return Number(count) > 0;
}

/**
 * Opens a report again, which is only done when the action it was closed for could not be taken.
 * @returns Whether the report was closed.
 */
export async function reopenReport(db: Database, guildId: Snowflake, reportId: string): Promise<boolean> {
	if (!isRowId(reportId)) return false;

	const count = await db.orm.public.Report.where({ id: BigInt(reportId), guildId: BigInt(guildId) }).updateAndCount({
		status: 'Open',
		action: null,
		caseId: null,
		moderatorId: null,
		closedAt: null
	});
	return Number(count) > 0;
}

/**
 * Sets the case a report was closed with, once the action that makes it was taken.
 */
export async function setReportCase(db: Database, guildId: Snowflake, reportId: string, caseId: number): Promise<void> {
	if (!isRowId(reportId)) return;

	await db.orm.public.Report.where({ id: BigInt(reportId), guildId: BigInt(guildId) }).updateAndCount({ caseId });
}

/**
 * Keeps the message of a report in `reports.channel`, once it is sent, so the dashboard can close it too.
 */
export async function setReportLogMessage(
	db: Database,
	guildId: Snowflake,
	reportId: string,
	channelId: Snowflake,
	messageId: Snowflake
): Promise<void> {
	if (!isRowId(reportId)) return;

	await db.orm.public.Report.where({ id: BigInt(reportId), guildId: BigInt(guildId) }).updateAndCount({
		logChannelId: BigInt(channelId),
		logMessageId: BigInt(messageId)
	});
}

/**
 * Deletes a report, which is only done to one that could not be delivered to the moderators.
 * @returns Whether the report existed.
 */
export async function deleteReport(db: Database, guildId: Snowflake, reportId: string): Promise<boolean> {
	if (!isRowId(reportId)) return false;

	const count = await db.orm.public.Report.where({ id: BigInt(reportId), guildId: BigInt(guildId) }).deleteAndCount();
	return Number(count) > 0;
}

/**
 * Claims an open report for a moderator, when it is held by who the caller saw holding it, so two moderators who claim
 * it at once do not both get it and a take over does not take it from somebody else than the one it confirmed.
 * @param expected Who held the claim when the caller read the report, `null` when nobody did.
 * @returns Whether the report was claimed: `false` when it is not open, or its claim changed meanwhile.
 */
export async function claimReport(
	db: Database,
	guildId: Snowflake,
	reportId: string,
	moderatorId: Snowflake,
	expected: Snowflake | null
): Promise<boolean> {
	if (!isRowId(reportId)) return false;

	const count = await db.orm.public.Report.where({
		id: BigInt(reportId),
		guildId: BigInt(guildId),
		status: 'Open',
		claimedBy: expected === null ? null : BigInt(expected)
	}).updateAndCount({ claimedBy: BigInt(moderatorId), claimedAt: now() });
	return Number(count) > 0;
}

/**
 * Releases the claim of an open report, when it is still held by who the caller saw holding it.
 * @returns Whether the claim was released: `false` when the report is not open, or its claim changed meanwhile.
 */
export async function releaseReportClaim(db: Database, guildId: Snowflake, reportId: string, expected: Snowflake): Promise<boolean> {
	if (!isRowId(reportId)) return false;

	const count = await db.orm.public.Report.where({
		id: BigInt(reportId),
		guildId: BigInt(guildId),
		status: 'Open',
		claimedBy: BigInt(expected)
	}).updateAndCount({ claimedBy: null, claimedAt: null });
	return Number(count) > 0;
}

/**
 * Opens a dismissed report again for a moderator. An actioned report has a case, which this would not undo, so it is
 * never opened again. The claim stays, as closing the report left it.
 * @returns Whether the report was dismissed.
 */
export async function reopenDismissedReport(db: Database, guildId: Snowflake, reportId: string, moderatorId: Snowflake): Promise<boolean> {
	if (!isRowId(reportId)) return false;

	const count = await db.orm.public.Report.where({ id: BigInt(reportId), guildId: BigInt(guildId), status: 'Dismissed' }).updateAndCount({
		status: 'Open',
		action: null,
		moderatorId: null,
		closedAt: null,
		reopenedBy: BigInt(moderatorId),
		reopenedAt: now()
	});
	return Number(count) > 0;
}

/**
 * Writes a note on a report of a guild, as long as it holds less than {@linkcode MaximumReportNotes}.
 * @param content The note, which the caller checked against `MaximumReportNoteLength`.
 */
export async function createReportNote(
	db: Database,
	guildId: Snowflake,
	reportId: string,
	authorId: Snowflake,
	content: string
): Promise<ReportNoteCreateOutcome> {
	if (!isRowId(reportId)) return { kind: 'notFound' };

	return db.transaction(async (tx) => {
		const report = await tx.orm.public.Report.first({ id: BigInt(reportId), guildId: BigInt(guildId) });
		if (report === null) return { kind: 'notFound' };
		if ((await countReportNotes(tx.orm, guildId, reportId)) >= MaximumReportNotes) return { kind: 'full' };

		const row = await tx.orm.public.ReportNote.create({
			reportId: BigInt(reportId),
			guildId: BigInt(guildId),
			authorId: BigInt(authorId),
			content
		});
		return { kind: 'created', note: toReportNote(row) };
	});
}

/**
 * Reads the notes of a report of a guild, oldest first.
 */
export async function fetchReportNotes(orm: Orm, guildId: Snowflake, reportId: string): Promise<ReportNote[]> {
	if (!isRowId(reportId)) return [];

	const rows = await orm.public.ReportNote.where({ guildId: BigInt(guildId), reportId: BigInt(reportId) })
		.orderBy((note) => note.id.asc())
		.limit(MaximumReportNotes)
		.all();
	return rows.map((row) => toReportNote(row));
}

/**
 * Reads a note of a report of a guild.
 */
export async function fetchReportNote(orm: Orm, guildId: Snowflake, reportId: string, noteId: string): Promise<ReportNote | null> {
	if (!isRowId(reportId) || !isRowId(noteId)) return null;

	const row = await orm.public.ReportNote.first({ id: BigInt(noteId), guildId: BigInt(guildId), reportId: BigInt(reportId) });
	return row === null ? null : toReportNote(row);
}

/**
 * Counts the notes of a report of a guild.
 */
export async function countReportNotes(orm: Orm, guildId: Snowflake, reportId: string): Promise<number> {
	if (!isRowId(reportId)) return 0;

	const { total } = await orm.public.ReportNote.where({ guildId: BigInt(guildId), reportId: BigInt(reportId) }).aggregate((aggregate) => ({
		total: aggregate.count()
	}));
	return Number(total);
}

/**
 * Deletes a note of a report of a guild.
 * @returns Whether the note existed.
 */
export async function deleteReportNote(db: Database, guildId: Snowflake, reportId: string, noteId: string): Promise<boolean> {
	if (!isRowId(reportId) || !isRowId(noteId)) return false;

	const count = await db.orm.public.ReportNote.where({
		id: BigInt(noteId),
		guildId: BigInt(guildId),
		reportId: BigInt(reportId)
	}).deleteAndCount();
	return Number(count) > 0;
}
