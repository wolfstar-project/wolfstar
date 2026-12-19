import type { ApiAuthRequest } from '#lib/api/Auth';
import { isRecord, resolveModerator } from '#lib/api/cases';
import { MaximumCaseStaffNoteLength } from '#lib/moderation/caseEdits';
import { isReportModerationVerb, ReportModerationVerbs } from '#lib/moderation/reports/ids';
import type { ReportModerationVerb } from '#lib/moderation/reports/ids';
import { ReportReasonMaximumLength } from '#lib/moderation/reports/render';
import { closeReportLogMessage } from '#lib/moderation/reports/review';
import type { ReportReviewOutcome } from '#lib/moderation/reports/review';
import { container } from '@wolfstar/http-framework';
import { HttpCodes } from '@wolfstar/plugin-api';
import type { Route } from '@wolfstar/plugin-api';
import { PermissionFlagsBits } from 'discord-api-types/v10';
import { fetchReport } from 'wolfstar-database';
import type { Report } from 'wolfstar-database';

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

	await closeReportLogMessage(report, outcome.status);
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
