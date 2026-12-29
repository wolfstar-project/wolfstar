import type { ApiAuthRequest } from '#lib/api/Auth';
import { isRecord, resolveModerator } from '#lib/api/cases';
import { MaximumCaseStaffNoteLength } from '#lib/moderation/caseEdits';
import { isReportModerationVerb, ReportModerationVerbs } from '#lib/moderation/reports/ids';
import type { ReportModerationVerb } from '#lib/moderation/reports/ids';
import { ReportReasonMaximumLength } from '#lib/moderation/reports/render';
import { closeReportLogMessage } from '#lib/moderation/reports/review';
import type { ReportReviewOutcome } from '#lib/moderation/reports/review';
import type { ReportToolActor, ReportToolFailure } from '#lib/moderation/reports/tools';
import { CommandPermissionLevel, hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { container } from '@wolfstar/http-framework';
import { HttpCodes } from '@wolfstar/plugin-api';
import type { Route } from '@wolfstar/plugin-api';
import { PermissionFlagsBits } from 'discord-api-types/v10';
import type { Snowflake } from 'discord-api-types/v10';
import { fetchReport, MaximumReportNoteLength } from 'wolfstar-database';
import type { Report, ReportNote } from 'wolfstar-database';

/**
 * Checks that who makes a request to a route of a report is a moderator of its guild, with the level the buttons of a
 * report ask for (`Moderate Members` in a server with no moderator roles), and finds the report, which has to be open.
 * The request is answered when they are not, or when the report cannot be found (404) or is closed (409).
 *
 * @returns The report and the member, or `null` when the request was answered.
 */
export async function resolveModeratedReport(
	request: ApiAuthRequest,
	response: Route.Response
): Promise<{ report: Report; moderatorId: string } | null> {
	const moderator = await resolveModerator(request, response, PermissionFlagsBits.ModerateMembers);
	if (moderator === null) {
		return null;
	}

	const report = await fetchReport(container.prisma.orm, moderator.guildId, request.params.report ?? '');
	if (report === null) {
		response.error(HttpCodes.NotFound);
		return null;
	}
	if (report.status !== 'Open') {
		response.status(HttpCodes.Conflict).json(['report: The report is already closed.']);
		return null;
	}

	return { report, moderatorId: moderator.moderatorId };
}

/**
 * Checks that who makes a request to a tool of a report (its notes, its claim, opening it again) is a moderator of its
 * guild, as {@linkcode resolveModeratedReport} does, and finds the report, open or closed. The request is answered when
 * they are not, or with `404 { code: 'notFound' }` when the report is not one of the guild.
 *
 * @returns The report and who uses the tool, or `null` when the request was answered.
 */
export async function resolveReportTool(
	request: ApiAuthRequest,
	response: Route.Response
): Promise<{ report: Report; actor: ReportToolActor } | null> {
	const moderator = await resolveModerator(request, response, PermissionFlagsBits.ModerateMembers);
	if (moderator === null) {
		return null;
	}

	const report = await fetchReport(container.prisma.orm, moderator.guildId, request.params.report ?? '');
	if (report === null) {
		response.status(HttpCodes.NotFound).json({ code: 'notFound' } satisfies ReportToolFailure);
		return null;
	}

	return {
		report,
		actor: { moderatorId: moderator.moderatorId, isAdministrator: () => isGuildAdministrator(moderator.guildId, moderator.moderatorId) }
	};
}

/**
 * Whether a member of a guild passes the administrator check of the commands, which lets them delete the note of
 * another moderator and release a claim they do not hold.
 */
async function isGuildAdministrator(guildId: string, userId: string): Promise<boolean> {
	const member = await container.gatewayClient.members.fetch(guildId, userId).catch(() => null);
	if (!member) {
		return false;
	}

	const permissions = await member.permissions;
	return hasCommandPermissionLevel(
		{ guildId, member: { user: { id: userId }, roles: member.roles.ids, permissions: permissions.bitField.toString() } },
		CommandPermissionLevel.Administrator
	);
}

/**
 * The status each refusal of a tool of a report is answered with.
 */
const ReportToolFailureStatuses = {
	notFound: HttpCodes.NotFound,
	noteNotFound: HttpCodes.NotFound,
	notClaimer: HttpCodes.Forbidden,
	notAuthor: HttpCodes.Forbidden,
	closed: HttpCodes.Conflict,
	claimed: HttpCodes.Conflict,
	notClaimed: HttpCodes.Conflict,
	changed: HttpCodes.Conflict,
	notDismissed: HttpCodes.Conflict,
	tooManyNotes: HttpCodes.Conflict
} as const satisfies Record<ReportToolFailure['code'], HttpCodes>;

/**
 * Answers a refused tool of a report with its `{ code }`, and who holds the claim when the code is about them.
 */
export function answerReportToolFailure(response: Route.Response, failure: ReportToolFailure) {
	return response.status(ReportToolFailureStatuses[failure.code]).json(failure);
}

/**
 * Answers a body that could not be read, `400 { code: 'invalidBody', errors }`, one `key: message` for each problem.
 */
export function answerInvalidReportBody(response: Route.Response, errors: Array<string>) {
	return response.status(HttpCodes.BadRequest).json({ code: 'invalidBody', errors });
}

/**
 * A note as the API answers it.
 */
export function serializeReportNote(note: ReportNote) {
	return {
		id: note.id,
		reportId: note.reportId,
		authorId: note.authorId,
		content: note.content,
		createdAt: new Date(note.createdAt).toISOString()
	};
}

/**
 * The claim of a report and who opened it again, as the API answers them.
 */
export function serializeReportTracking(report: Report) {
	return {
		id: report.id,
		status: report.status,
		claimedBy: report.claimedBy,
		claimedAt: report.claimedAt === null ? null : new Date(report.claimedAt).toISOString(),
		reopenedBy: report.reopenedBy,
		reopenedAt: report.reopenedAt === null ? null : new Date(report.reopenedAt).toISOString()
	};
}

/**
 * The body of `POST /guilds/:guild/reports/:report/notes`.
 */
export interface ReportNoteBody {
	content: string;
}

/**
 * The body of `POST /guilds/:guild/reports/:report/claim`.
 */
export interface ReportClaimBody {
	/**
	 * The moderator the caller confirmed taking the claim over from, or `null` to claim a report nobody holds. A take
	 * over names who it takes the claim from, so a claim that changed hands meanwhile is not taken from somebody else.
	 */
	takeOverFrom: Snowflake | null;
}

/**
 * Reads the body of a new note: a text of {@linkcode MaximumReportNoteLength} characters at most, which is not blank.
 */
export function parseReportNoteBody(body: unknown): ParsedReportBody<ReportNoteBody> {
	if (!isRecord(body)) {
		return { errors: ['body: The body must be an object.'] };
	}

	const errors: Array<string> = [];
	const content = readText(body.content, MaximumReportNoteLength, 'content', errors);
	if (errors.length > 0) {
		return { errors };
	}
	if (content === null) {
		return { errors: ['content: Must not be empty.'] };
	}
	return { data: { content } };
}

/**
 * Reads the body of a claim, which may be empty.
 */
export function parseReportClaimBody(body: unknown): ParsedReportBody<ReportClaimBody> {
	if (body === null || body === undefined) {
		return { data: { takeOverFrom: null } };
	}
	if (!isRecord(body)) {
		return { errors: ['body: The body must be an object.'] };
	}

	const errors: Array<string> = [];
	const takeOverFrom = readSnowflake(body.takeOverFrom, 'takeOverFrom', errors);
	return errors.length > 0 ? { errors } : { data: { takeOverFrom } };
}
/**
 * Answers a route of a report with what became of it, and closes its message in Discord once it is done.
 *
 * @remarks `200` with `{ caseId, warnings }`, `409` when another moderator closed it first, `422` with `{ error }`, the
 * translated reason, when the action could not be taken: the report is open again then.
 */
export async function answerReportReview(report: Report, outcome: ReportReviewOutcome, response: Route.Response) {
	if (outcome.kind === 'closed') {
		return response.status(HttpCodes.Conflict).json(['report: The report is already closed.']);
	}
	if (outcome.kind === 'refused') {
		return response.status(HttpCodes.UnprocessableEntity).json({ error: outcome.message });
	}

	await closeReportLogMessage(report, outcome.status, outcome.menu);
	return response.json({ caseId: outcome.caseId, warnings: outcome.warnings });
}

/**
 * The body of `POST /guilds/:guild/reports/:report/action`.
 */
export interface ReportActionBody {
	action: ReportModerationVerb;
	/** As a moderator writes it, `1h`; a timeout lasts an hour without one. */
	duration: string;
	reason: string;
	staffNote: string | null;
	notify: boolean;
	deleteMessage: boolean;
}

/**
 * The body of `POST /guilds/:guild/reports/:report/dismiss`.
 */
export interface ReportDismissBody {
	deleteMessage: boolean;
	blockReporter: boolean;
}

export type ParsedReportBody<T> = { data: T; errors?: undefined } | { data?: undefined; errors: Array<string> };

/**
 * Reads the body of the action on a report, one `key: message` for each thing that is wrong.
 */
export function parseReportActionBody(body: unknown): ParsedReportBody<ReportActionBody> {
	if (!isRecord(body)) {
		return { errors: ['body: The body must be an object.'] };
	}

	const errors: Array<string> = [];
	const action = typeof body.action === 'string' && isReportModerationVerb(body.action) ? body.action : null;
	if (action === null) {
		errors.push(`action: Must be one of ${ReportModerationVerbs.join(', ')}.`);
	}

	const duration = readText(body.duration, 32, 'duration', errors) ?? '';
	const reason = readText(body.reason, ReportReasonMaximumLength, 'reason', errors) ?? '';
	const staffNote = readText(body.staffNote, MaximumCaseStaffNoteLength, 'staffNote', errors);
	const notify = readBoolean(body.notify, 'notify', errors);
	const deleteMessage = readBoolean(body.deleteMessage, 'deleteMessage', errors);

	if (errors.length > 0 || action === null) {
		return { errors };
	}
	return { data: { action, duration, reason, staffNote, notify, deleteMessage } };
}

/**
 * Reads the body of the dismissal of a report, which may be empty.
 */
export function parseReportDismissBody(body: unknown): ParsedReportBody<ReportDismissBody> {
	if (body === null || body === undefined) {
		return { data: { deleteMessage: false, blockReporter: false } };
	}
	if (!isRecord(body)) {
		return { errors: ['body: The body must be an object.'] };
	}

	const errors: Array<string> = [];
	const deleteMessage = readBoolean(body.deleteMessage, 'deleteMessage', errors);
	const blockReporter = readBoolean(body.blockReporter, 'blockReporter', errors);
	return errors.length > 0 ? { errors } : { data: { deleteMessage, blockReporter } };
}

/**
 * Reads an optional text: missing, `null` or blank is `null`.
 */
function readText(value: unknown, maximum: number, key: string, errors: Array<string>): string | null {
	if (value === undefined || value === null) {
		return null;
	}
	if (typeof value !== 'string') {
		errors.push(`${key}: Must be a text.`);
		return null;
	}

	const text = value.trim();
	if (text.length > maximum) {
		errors.push(`${key}: Cannot be longer than ${maximum} characters.`);
		return null;
	}
	return text.length === 0 ? null : text;
}

/**
 * Reads an optional ID of Discord, `null` when it is missing.
 */
function readSnowflake(value: unknown, key: string, errors: Array<string>): Snowflake | null {
	if (value === undefined || value === null) {
		return null;
	}
	if (typeof value === 'string' && SnowflakePattern.test(value)) {
		return value;
	}
	errors.push(`${key}: Must be the ID of a user.`);
	return null;
}

const SnowflakePattern = /^\d{17,20}$/;

/**
 * Reads an optional switch, `false` when it is missing.
 */
function readBoolean(value: unknown, key: string, errors: Array<string>): boolean {
	if (value === undefined) {
		return false;
	}
	if (typeof value === 'boolean') {
		return value;
	}
	errors.push(`${key}: Must be true or false.`);
	return false;
}
