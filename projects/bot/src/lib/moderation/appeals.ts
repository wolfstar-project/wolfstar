import { readSettings } from '#lib/database/settings/functions';
import type { ModerationManager } from '#lib/moderation/managers/ModerationManager';
import { TypeVariation } from '#utils/moderationConstants';
import { getWebsiteUrl } from '#utils/website';
import { decodeCustomIdContent, encodeCustomId } from '@wolfstar/http-framework-utilities';
import type { Snowflake } from 'discord-api-types/v10';
import type { ReadonlyGuildData } from 'wolfstar-database';

/**
 * The name of the interaction handler of the buttons of an appeal, which is also the first part of their custom IDs.
 */
export const AppealHandlerName = 'appeal';

/**
 * The longest reason of a decision, the one the modal of the buttons and the `reason` option of `/appeal` ask for.
 */
export const MaximumAppealReasonLength = 500;

/**
 * The longest message `/appeal send` takes: a direct message holds 2000 characters, and it goes with a line that says
 * what it is about.
 */
export const MaximumAppealMessageLength = 1500;

/**
 * The highest number of a case, which is an `int4` in the database.
 */
const MaximumCaseNumber = 2_147_483_647;

/**
 * The types of case a member can appeal, each enabled by a setting of the guild. A `Timeout` is a mute that Discord
 * keeps (a mute is one when its duration fits, see `isMuteTimeout`), so it follows `appeals.mutes`.
 */
export const AppealableTypes = [TypeVariation.Ban, TypeVariation.Mute, TypeVariation.Timeout, TypeVariation.Warning] as const;
export type AppealableType = (typeof AppealableTypes)[number];

/**
 * The settings that say which types of case a guild takes appeals for.
 */
export type AppealTypeSettings = Pick<ReadonlyGuildData, 'appealsEnabled' | 'appealsBans' | 'appealsMutes' | 'appealsWarnings'>;

/**
 * The kind of a case as the appeals tell them apart: a case saved as a `Timeout` is a mute.
 */
export function getAppealKind(type: TypeVariation) {
	return type === TypeVariation.Timeout ? TypeVariation.Mute : type;
}

/**
 * Whether a form takes a type of case, which it lists as it was saved: a form that lists mutes takes the timeouts too.
 */
export function formTakesType(types: readonly number[], type: TypeVariation) {
	const kind = getAppealKind(type);
	return types.length === 0 || types.some((entry) => getAppealKind(entry) === kind);
}

/**
 * Whether a guild takes the appeals of a type of case.
 *
 * @param settings - The settings of the guild.
 * @param type - The type of the case.
 */
export function isAppealable(settings: AppealTypeSettings, type: TypeVariation) {
	if (!settings.appealsEnabled) return false;
	switch (getAppealKind(type)) {
		case TypeVariation.Ban:
			return settings.appealsBans;
		case TypeVariation.Mute:
			return settings.appealsMutes;
		case TypeVariation.Warning:
			return settings.appealsWarnings;
		default:
			return false;
	}
}

/**
 * The page of the website where a member appeals the cases of a guild. The direct message of a case links to it: the
 * case does not have its number yet when the message is sent, so the page lists the cases the member can appeal.
 */
export function getAppealUrl(guildId: Snowflake) {
	return `${getWebsiteUrl()}/app/appeal/${guildId}`;
}

/**
 * Whether the direct message of a case links to the appeal page, read when the message is written.
 */
export async function shouldLinkAppeal(guildId: Snowflake, type: TypeVariation, undo: boolean) {
	if (undo) return false;
	return isAppealable(await readSettings(guildId), type);
}

/**
 * The most warnings a member can appeal at once, the latest ones: warnings add up without end, and each one listed is
 * work for the bot and the website.
 */
export const MaximumAppealableWarnings = 10;

/**
 * What {@linkcode findAppealableCases} reads of a case.
 */
export interface AppealableCase {
	readonly id: number;
	readonly type: TypeVariation;
	readonly userId: Snowflake;
	isUndo(): boolean;
	isArchived(): boolean;
	isCompleted(): boolean;
}

/**
 * The cases of a member they can appeal: the latest one of each type the guild takes appeals for, when it is still in
 * course (not undone, not ended, not archived). A warning is the exception: warnings add up (each one counts toward the
 * thresholds until it is removed or ends), so each one in course is appealable, not only the latest, up to {@linkcode MaximumAppealableWarnings} of them.
 *
 * @param entries - The cases of the guild, or of the member.
 * @param userId - The member.
 * @param settings - The settings of the guild.
 * @param appealed - The numbers of the cases that have an appeal already: they do not take one of the places of the warnings.
 */
export function findAppealableCases<Entry extends AppealableCase>(
	entries: Iterable<Entry>,
	userId: Snowflake,
	settings: AppealTypeSettings,
	appealed: ReadonlySet<number> = new Set()
): Entry[] {
	const latest = new Map<TypeVariation, Entry>();
	const warnings: Entry[] = [];
	const answered: Entry[] = [];
	for (const entry of entries) {
		if (entry.userId !== userId || entry.isArchived() || !isAppealable(settings, entry.type)) continue;

		const kind = getAppealKind(entry.type);
		if (kind === TypeVariation.Warning) {
			// The case that removes a warning is one of the kind too, but it ends the warning it removes, so it is not a case in itself:
			if (!entry.isUndo() && !entry.isCompleted()) (appealed.has(entry.id) ? answered : warnings).push(entry);
			continue;
		}

		// A role mute and a timeout are two restrictions that can hold at once, so each keeps its own latest case, even though
		// they share one setting and one form type: the end of a short timeout must not hide a role mute that still stands.
		const known = latest.get(entry.type);
		if (known === undefined || entry.id > known.id) latest.set(entry.type, entry);
	}

	const cases = [...latest.values()].filter((entry) => !entry.isUndo() && !entry.isCompleted());
	return [...cases, ...answered, ...warnings.sort((a, b) => b.id - a.id).slice(0, MaximumAppealableWarnings)].sort((a, b) => b.id - a.id);
}

/**
 * Reads the `appeal` option of `/appeal`: the number of the case, which the autocomplete fills in and a moderator may
 * write by hand, with its `#` too.
 *
 * @returns The number, `null` when it cannot be the one of a case.
 */
export function parseAppealCase(value: string) {
	const digits = value.trim().replace(/^#/, '');
	if (!/^\d{1,10}$/.test(digits)) return null;

	const caseId = Number(digits);
	return caseId > 0 && caseId <= MaximumCaseNumber ? caseId : null;
}

/**
 * What a button of an appeal does: `accept` undoes the case, `deny` keeps it; each asks for a reason in a modal, which
 * `submit` is the custom ID of.
 */
export type AppealVerb = 'accept' | 'deny';

export interface AppealAction {
	appealId: string;
	verb: AppealVerb;
	/** Whether it is the modal of the reason, not the button that opens it. */
	submit: boolean;
}

/**
 * Builds the custom ID of a button, or of the modal it opens, `appeal.<appealId>.<verb>:<submit>`.
 */
export function encodeAppealId(action: AppealAction) {
	return encodeCustomId(AppealHandlerName, action.appealId, `${action.verb}:${action.submit ? 1 : 0}`);
}

/**
 * Reads what {@linkcode encodeAppealId} wrote.
 *
 * @returns The action, `null` when the custom ID is not one of an appeal.
 */
export function decodeAppealId(content: unknown): AppealAction | null {
	const decoded = decodeCustomIdContent(content);
	if (decoded === null || !/^\d{1,19}$/.test(decoded.sessionId)) return null;

	const [verb, submit] = decoded.action.split(':');
	if ((verb !== 'accept' && verb !== 'deny') || (submit !== '0' && submit !== '1')) return null;
	return { appealId: decoded.sessionId, verb, submit: submit === '1' };
}

/**
 * The action that undoes an appealable case.
 */
export function getAppealUndoActionName(type: AppealableType) {
	switch (type) {
		case TypeVariation.Ban:
			return 'ban' as const;
		case TypeVariation.Mute:
			return 'mute' as const;
		case TypeVariation.Timeout:
			return 'timeout' as const;
		case TypeVariation.Warning:
			return 'warning' as const;
	}
}

export type AppealCase = ModerationManager.Entry;
