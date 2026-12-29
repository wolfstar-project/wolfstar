import type { ApiAuthRequest } from '#lib/api/Auth';
import type { ModerationManager } from '#lib/moderation';
import { MaximumCaseReasonLength, MaximumCaseStaffNoteLength } from '#lib/moderation/caseEdits';
import { CommandPermissionLevel, hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { getModeration } from '#utils/functions';
import { isNullish } from '@sapphire/utilities';
import { container } from '@wolfstar/http-framework';
import { HttpCodes, type Route } from '@wolfstar/plugin-api';
import { PermissionFlagsBits } from 'discord-api-types/v10';
import { isCaseHash } from 'wolfstar-database';

/**
 * The most characters the duration of a case takes when it is written, as the `duration` option of `/case edit`.
 */
export const MaximumCaseDurationLength = 50;

/**
 * A case, and who asks to change it.
 */
export interface ModeratedCase {
	entry: ModerationManager.Entry;
	/** The ID of the member who asks. */
	moderatorId: string;
}

/**
 * Checks that who makes a request to a route of a case is a moderator of the guild of its path, and finds the case.
 * The request is answered when they are not, or when the guild or the case cannot be found.
 *
 * @remarks
 *
 * Reading a case is for whoever can open the dashboard, and the dashboard reads it from the database. Changing one
 * goes through here, since the moderation log and the task of the case follow the change, and it is for the moderator
 * level, the one `/case` requires: the `rolesModerator` roles, an administrator or the owner. A server with no moderator
 * roles asks for `Manage Server`, the permission `/case` is registered with.
 *
 * @returns The case and the member, or `null` when the request was answered.
 */
export async function resolveModeratedCase(request: ApiAuthRequest, response: Route.Response): Promise<ModeratedCase | null> {
	const moderator = await resolveModerator(request, response, PermissionFlagsBits.ManageGuild);
	if (moderator === null) return null;

	const { guildId, moderatorId } = moderator;
	const reference = parseCaseReference(request.params.case);
	const moderation = await getModeration(guildId);
	const entry =
		reference === null
			? null
			: reference.hash === undefined
				? await moderation.fetch(reference.id)
				: await moderation.fetchByHash(reference.hash);
	if (entry === null) {
		response.error(HttpCodes.NotFound);
		return null;
	}

	return { entry, moderatorId };
}

/**
 * Checks that who makes a request is a moderator of the guild of its path: the moderator roles, an administrator or the
 * owner, or, in a server with no moderator roles, a member with `fallback`. The request is answered when they are not,
 * or when the guild or the member cannot be found.
 *
 * @returns The guild and the member, or `null` when the request was answered.
 */
export async function resolveModerator(
	request: ApiAuthRequest,
	response: Route.Response,
	fallback: bigint
): Promise<{ guildId: string; moderatorId: string } | null> {
	const guildId = request.params.guild;

	const guild = await container.gatewayClient.guilds.resolve(guildId);
	if (!guild) {
		response.error(HttpCodes.BadRequest);
		return null;
	}

	const moderatorId = request.auth!.id;
	const member = await container.gatewayClient.members.fetch(guildId, moderatorId).catch(() => null);
	if (!member) {
		response.error(HttpCodes.BadRequest);
		return null;
	}

	const permissions = await member.permissions;
	const allowed = await hasCommandPermissionLevel(
		{ guildId, member: { user: { id: moderatorId }, roles: member.roles.ids, permissions: permissions.bitField.toString() } },
		CommandPermissionLevel.Moderator,
		fallback
	);
	if (!allowed) {
		response.error(HttpCodes.Forbidden);
		return null;
	}

	return { guildId, moderatorId };
}

/**
 * Reads the number of a case from the path: a whole number the `id` column holds.
 */
export function parseCaseId(value: string | undefined): number | null {
	if (value === undefined || !/^\d{1,10}$/u.test(value)) return null;

	const id = Number(value);
	return id >= 1 && id <= 2_147_483_647 ? id : null;
}

/**
 * A case as the path of a route names it: by its number, or by its ID (the hash).
 */
export type CaseReference = { id: number; hash?: undefined } | { hash: string; id?: undefined };

/**
 * Reads what the path names: the number of a case, `12`, or its ID, `a1b2c3d4` (in any case). An ID starts with a letter,
 * so the two never mean the same text.
 */
export function parseCaseReference(value: string | undefined): CaseReference | null {
	if (value === undefined) return null;
	if (isCaseHash(value)) return { hash: value.toLowerCase() };

	const id = parseCaseId(value);
	return id === null ? null : { id };
}

/**
 * What a request to edit a case gives. A key that is left out is not changed.
 */
export interface CaseEditBody {
	/** `null` removes the reason. */
	reason?: string | null;
	/** What a moderator writes in `/case edit`, as `2h`, where `0` removes the duration. */
	duration?: string;
	/** `null` removes the note of the moderators. */
	staffNote?: string | null;
	/** Whether the user of the case is told about the new reason or duration in a direct message. */
	notify: boolean;
}

/**
 * What a request to archive a case gives.
 */
export interface CaseCloseBody {
	/** Why the case is closed. */
	reason: string | null;
	/** Whether the user of the case is told in a direct message. */
	notify: boolean;
}

export interface ParsedBody<T> {
	data?: T;
	/** What is wrong, one `key: message` each. */
	errors?: string[];
}

/**
 * Checks the body of a request to edit a case.
 */
export function parseCaseEditBody(body: unknown): ParsedBody<CaseEditBody> {
	if (!isRecord(body)) return { errors: ['body: The body must be an object.'] };

	const errors: string[] = [];
	const data: CaseEditBody = { notify: false };

	if ('reason' in body) {
		const reason = readText(body.reason, MaximumCaseReasonLength, 'reason', errors);
		if (reason !== undefined) data.reason = reason;
	}
	if ('staffNote' in body) {
		const staffNote = readText(body.staffNote, MaximumCaseStaffNoteLength, 'staffNote', errors);
		if (staffNote !== undefined) data.staffNote = staffNote;
	}
	if ('duration' in body) {
		const duration = body.duration;
		if (typeof duration !== 'string' || duration.trim().length === 0 || duration.length > MaximumCaseDurationLength) {
			errors.push(`duration: Must be a text of 1 to ${MaximumCaseDurationLength} characters, such as "2h", or "0" to remove it.`);
		} else {
			data.duration = duration.trim();
		}
	}
	if ('notify' in body) {
		if (typeof body.notify === 'boolean') data.notify = body.notify;
		else errors.push('notify: Must be true or false.');
	}

	if (errors.length === 0 && data.reason === undefined && data.duration === undefined && data.staffNote === undefined) {
		errors.push('body: Give at least one of reason, duration and staffNote.');
	}

	return errors.length === 0 ? { data } : { errors };
}

/**
 * Checks the body of a request to archive a case, which may be empty.
 */
export function parseCaseCloseBody(body: unknown): ParsedBody<CaseCloseBody> {
	if (isNullish(body)) return { data: { reason: null, notify: false } };
	if (!isRecord(body)) return { errors: ['body: The body must be an object.'] };

	const errors: string[] = [];
	const reason = 'reason' in body ? readText(body.reason, MaximumCaseReasonLength, 'reason', errors) : undefined;

	let notify = false;
	if ('notify' in body) {
		if (typeof body.notify === 'boolean') notify = body.notify;
		else errors.push('notify: Must be true or false.');
	}

	return errors.length === 0 ? { data: { reason: reason ?? null, notify } } : { errors };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a text or `null`, where a text with nothing but blanks is `null` too.
 *
 * @returns `undefined` when the value is neither, and what is wrong was added to `errors`.
 */
function readText(value: unknown, maximum: number, key: string, errors: string[]): string | null | undefined {
	if (value === null) return null;
	if (typeof value !== 'string') {
		errors.push(`${key}: Must be a text, or null to remove it.`);
		return undefined;
	}

	const text = value.trim();
	if (text.length > maximum) {
		errors.push(`${key}: Cannot be longer than ${maximum} characters.`);
		return undefined;
	}

	return text.length === 0 ? null : text;
}
