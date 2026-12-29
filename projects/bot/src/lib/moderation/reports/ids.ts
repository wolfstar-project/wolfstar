import { decodeCustomIdContent, encodeCustomId } from '@wolfstar/http-framework-utilities';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * The name of the interaction handler of the reports, which is also the first part of their custom IDs.
 */
export const ReportHandlerName = 'report';

/**
 * The moderation actions the moderators can take from a report, in the order the modal of `Take Action` lists them.
 */
export const ReportModerationVerbs = ['warn', 'timeout', 'mute', 'kick', 'softban', 'ban', 'note'] as const;
export type ReportModerationVerb = (typeof ReportModerationVerbs)[number];

/**
 * What a component or a modal of a report does:
 *
 * - `new`: the modal a member writes the reason of their report in.
 * - `action`: the button that opens the modal of a moderation action, and that modal, which picks the action.
 * - `dismiss`: the button that closes the report without an action, and the modal it opens when there is more to do.
 * - `history`: the button that lists the cases of the reported member.
 * - `claim`: the button that claims the report, or releases it for who holds the claim.
 * - `takeOver`: the button of the prompt that takes the claim over from another moderator.
 * - `note`: the item of the menu that opens the modal of a new note, and that modal.
 * - `notes`: the item of the menu that lists the notes.
 * - `reopen`: the item of the menu that opens a dismissed report again.
 */
export type ReportVerb = 'new' | 'action' | 'dismiss' | 'history' | 'claim' | 'takeOver' | 'note' | 'notes' | 'reopen';

export interface ReportAction {
	verb: ReportVerb;

	/**
	 * The ID of the report. For `new` the report does not exist yet, so it is the ID of the user who is reported.
	 */
	id: string;

	/**
	 * The message that is reported, only for `new` and when a message is reported. For `takeOver`, the moderator who
	 * held the claim when the prompt was shown, so the claim is not taken from somebody else who claimed it meanwhile.
	 */
	messageId: Snowflake | null;

	/**
	 * Whether this is the modal of the verb, and not the component that opens it.
	 */
	submit: boolean;
}

/**
 * Builds the custom ID of a component or a modal of a report, `report.<id>.<verb>:<messageId>:<submit>`.
 *
 * @remarks The report is read from the database by its ID, so its components keep working after a restart and on any
 * process.
 */
export function encodeReportId(action: ReportAction) {
	return encodeCustomId(ReportHandlerName, action.id, `${action.verb}:${action.messageId ?? 0}:${action.submit ? 1 : 0}`);
}

const Verbs = new Set<string>(['new', 'action', 'dismiss', 'history', 'claim', 'takeOver', 'note', 'notes', 'reopen']);
const IdRegExp = /^\d{1,20}$/;
const SnowflakeRegExp = /^\d{17,20}$/;

/**
 * Reads what {@linkcode encodeReportId} wrote from the content the framework parsed out of a custom ID.
 *
 * @returns The action, or `null` when the custom ID is not one of a report.
 */
export function decodeReportId(content: unknown): ReportAction | null {
	const decoded = decodeCustomIdContent(content);
	if (decoded === null || !IdRegExp.test(decoded.sessionId)) return null;

	const [verb, messageId, submit] = decoded.action.split(':');
	if (verb === undefined || !Verbs.has(verb) || messageId === undefined) return null;
	if (messageId !== '0' && !SnowflakeRegExp.test(messageId)) return null;

	return { verb: verb as ReportVerb, id: decoded.sessionId, messageId: messageId === '0' ? null : messageId, submit: submit === '1' };
}

export function isReportModerationVerb(verb: string): verb is ReportModerationVerb {
	return ReportModerationVerbs.includes(verb as ReportModerationVerb);
}
