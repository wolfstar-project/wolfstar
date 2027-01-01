import { decodeCustomIdContent, encodeCustomId } from '@wolfstar/http-framework-utilities';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * The name of the interaction handler of the panel, which the page of the module in `/settings server` opens. It is also
 * the first part of its IDs.
 */
export const VerificationPanelHandlerName = 'verification';

/**
 * The name of the interaction handler of the members' side: the button of the verification message and the
 * challenges.
 */
export const VerificationMemberHandlerName = 'verificationMember';

/**
 * What a component of the panel does. Every one carries the revision the panel showed, which a write is made with:
 * - `home`: shows the summary again, read anew (`Reload` after a conflict too).
 * - `toggle`: turns the module on or off (`extra` holds `on` or `off`, what the panel offered).
 * - `create`, `createSubmit`: the modal of a new stage, and its submission.
 * - `stage`: the select menu that opens a stage.
 * - `edit`, `editSubmit`: the modal of the texts of a stage, and its submission (`extra` holds the challenge it sets).
 * - `audience`, `trigger`, `challenge`, `failure`, `role`: the select menus of a stage.
 * - `roleClear`: the stage gives no role.
 * - `up`, `down`, `switch`, `delete`: moves, switches or deletes a stage.
 * - `log`, `logClear`: the log channel.
 * - `post`: posts the verification message in the picked channel, or moves it there.
 */
export const VerificationPanelVerbs = [
	'home',
	'toggle',
	'create',
	'createSubmit',
	'stage',
	'edit',
	'editSubmit',
	'audience',
	'trigger',
	'challenge',
	'failure',
	'role',
	'roleClear',
	'up',
	'down',
	'switch',
	'delete',
	'log',
	'logClear',
	'post'
] as const;

export type VerificationPanelVerb = (typeof VerificationPanelVerbs)[number];

export interface VerificationPanelAction {
	/** The administrator who opened the panel, the only one that can use it. */
	readonly ownerId: Snowflake;
	readonly verb: VerificationPanelVerb;
	/** The revision of the verification the panel showed. */
	readonly revision: number;
	/** The stage the component is of, `''` for none. */
	readonly stageId: string;
	/** What else the verb needs, `''` for nothing. */
	readonly extra: string;
}

const PanelVerbs = new Set<string>(VerificationPanelVerbs);

/**
 * Builds the custom ID of a component of the panel, `verification.<ownerId>.<verb>:<revision>:<stageId>:<extra>`.
 */
export function encodeVerificationPanelId(action: VerificationPanelAction): string {
	return encodeCustomId(VerificationPanelHandlerName, action.ownerId, `${action.verb}:${action.revision}:${action.stageId}:${action.extra}`);
}

/**
 * Reads what {@linkcode encodeVerificationPanelId} wrote.
 *
 * @returns The action, `null` when the custom ID is not one of the panel.
 */
export function decodeVerificationPanelId(content: unknown): VerificationPanelAction | null {
	const decoded = decodeCustomIdContent(content);
	if (decoded === null) {
		return null;
	}

	const [verb, revision, stageId = '', extra = ''] = decoded.action.split(':');
	if (verb === undefined || !PanelVerbs.has(verb) || revision === undefined) {
		return null;
	}

	const revisionNumber = Number(revision);
	if (!Number.isSafeInteger(revisionNumber) || revisionNumber < 0) {
		return null;
	}

	return { ownerId: decoded.sessionId, verb: verb as VerificationPanelVerb, revision: revisionNumber, stageId, extra };
}

/**
 * The `extra` of a `toggle` button: the state the module gets when it is pressed.
 *
 * @remarks The button sets what the panel showed it would, and does not flip what is stored: a panel shown before
 * a write of the dashboard, or a click sent twice, would undo it. The switch is not covered by the revision, since the
 * dashboard writes it with the other settings.
 */
export function formatVerificationToggleTarget(enabled: boolean): string {
	return enabled ? 'on' : 'off';
}

/**
 * Reads what {@linkcode formatVerificationToggleTarget} wrote.
 *
 * @returns Whether the module is turned on, `null` when the button names no state.
 */
export function parseVerificationToggleTarget(extra: string): boolean | null {
	if (extra === 'on') {
		return true;
	}
	return extra === 'off' ? false : null;
}

/**
 * The challenge a component of the members' side was shown for: the row of the member, the stage it was on and the wrong
 * answers it had then.
 */
export interface VerificationChallengeRef {
	readonly rowId: string;
	readonly stageId: string;
	readonly attempts: number;
}

/**
 * What a component of the members' side does:
 * - `start`: the button of the verification message.
 * - `emoji`: an emoji of an `Emoji` stage (`index` says which button).
 * - `ask`: opens the modal of a `Question` stage again.
 * - `answer`: the submission of that modal.
 */
export type VerificationMemberAction =
	| { readonly verb: 'start'; readonly guildId: Snowflake }
	| (VerificationChallengeRef & { readonly verb: 'emoji'; readonly index: number })
	| (VerificationChallengeRef & { readonly verb: 'ask' | 'answer' });

/**
 * Builds the custom ID of a component of the members' side: `verificationMember.<guildId>.start`, or
 * `verificationMember.<rowId>.<verb>:<stageId>:<attempts>:<index>`.
 *
 * @remarks A member keeps one row through every stage, so the ID has the stage and the attempts of when the component was
 * shown: a click on an older one is refused, so a member cannot answer the same challenge twice, nor another stage with
 * the answer of this one.
 */
export function encodeVerificationMemberId(action: VerificationMemberAction): string {
	switch (action.verb) {
		case 'start':
			return encodeCustomId(VerificationMemberHandlerName, action.guildId, 'start');
		case 'emoji':
			return encodeCustomId(VerificationMemberHandlerName, action.rowId, `emoji:${action.stageId}:${action.attempts}:${action.index}`);
		case 'ask':
		case 'answer':
			return encodeCustomId(VerificationMemberHandlerName, action.rowId, `${action.verb}:${action.stageId}:${action.attempts}`);
	}
}

/**
 * Reads what {@linkcode encodeVerificationMemberId} wrote, and the button of a message posted by the old Onboarding,
 * whose content is the one of `start`.
 */
export function decodeVerificationMemberId(content: unknown): VerificationMemberAction | null {
	const decoded = decodeCustomIdContent(content);
	if (decoded === null) {
		return null;
	}

	const [verb, stageId, attempts, index] = decoded.action.split(':');
	if (verb === 'start') {
		return { verb, guildId: decoded.sessionId };
	}

	const attemptsNumber = readCount(attempts);
	if (stageId === undefined || attemptsNumber === null) {
		return null;
	}

	const challenge = { rowId: decoded.sessionId, stageId, attempts: attemptsNumber };
	if (verb === 'ask' || verb === 'answer') {
		return { verb, ...challenge };
	}

	const indexNumber = readCount(index);
	return verb === 'emoji' && indexNumber !== null ? { verb, ...challenge, index: indexNumber } : null;
}

function readCount(text: string | undefined): number | null {
	const value = text === undefined || text === '' ? Number.NaN : Number(text);
	return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
