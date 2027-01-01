import type { Snowflake } from 'discord-api-types/v10';
import { sortVerificationStages } from 'wolfstar-database';
import type { VerificationMember, VerificationSettings, VerificationStage } from 'wolfstar-database';

/**
 * How far before the member's join a row may have been written and still be of this stay: the clock of the bot and the
 * one of Discord are not the same.
 */
export const VerificationStayTolerance = 2000;

/**
 * Whether the row of a member is of their current stay in the guild. The one of an earlier stay, before they left and
 * joined again, says nothing about what they passed now.
 *
 * @param row - The latest row of the member.
 * @param joinedAt - When the member joined, `null` when Discord did not say: the row is taken as it is then.
 */
export function isOfCurrentStay(row: Pick<VerificationMember, 'createdAt'>, joinedAt: number | null): boolean {
	return joinedAt === null || row.createdAt >= joinedAt - VerificationStayTolerance;
}

/**
 * The stages a member has to pass, in the order they run: the enabled ones for everybody, and the ones for the flagged
 * members when a rule flagged them.
 */
export function getApplicableStages(stages: ReadonlyArray<VerificationStage>, flagged: boolean): Array<VerificationStage> {
	return sortVerificationStages(stages).filter((stage) => stage.enabled && (flagged || stage.audience === 'Everyone'));
}

/**
 * Whether the guild has a stage that holds the members a rule flags.
 */
export function canHoldFlaggedMembers(stages: ReadonlyArray<VerificationStage>): boolean {
	return stages.some((stage) => stage.enabled && stage.audience === 'Flagged');
}

/**
 * Whether the verification of a guild holds the members its rules and the Anti-Raid flag: the module is on, and has an
 * enabled stage for them.
 */
export function canVerificationHold(config: {
	readonly settings: Pick<VerificationSettings, 'verificationEnabled'>;
	readonly stages: ReadonlyArray<VerificationStage>;
}): boolean {
	return config.settings.verificationEnabled && canHoldFlaggedMembers(config.stages);
}

/**
 * What the stage of a member is worked out from.
 */
export type VerificationProgress = Pick<VerificationMember, 'flag' | 'passedStages' | 'stageId'>;

/**
 * The stage a member has to pass now, `null` when none is left.
 *
 * @remarks It is the one they are on, as long as it still is theirs to pass: another stage moved before it does not take
 * its place. Otherwise it is the first one they did not pass, so a stage that is deleted or disabled under them leads
 * to the next one.
 */
export function getCurrentStage(stages: ReadonlyArray<VerificationStage>, progress: VerificationProgress): VerificationStage | null {
	const left = getApplicableStages(stages, progress.flag !== null).filter((stage) => !progress.passedStages.includes(stage.id));
	return left.find((stage) => stage.id === progress.stageId) ?? left[0] ?? null;
}

/**
 * Whether a stage can start for a member: one that waits for Discord's onboarding starts once they completed it.
 */
export function canStartStage(stage: Pick<VerificationStage, 'trigger'>, completedNativeOnboarding: boolean): boolean {
	return stage.trigger === 'Join' || completedNativeOnboarding;
}

/**
 * Whether a flagged member whose time ran out was let in by hand: they lost the pending role, or got the verified one.
 * Without either role set nothing says so, and neither for the members no rule flagged, who never get them.
 *
 * @remarks Only the time limit asks it, before it removes a member. Roles change for other reasons too (a mute takes
 * them, the setting names another one), so a member who still answers is never read as let in from them. A verified role
 * that a stage they passed gives says nothing either.
 */
export function isLetInByHand(
	roleIds: ReadonlyArray<Snowflake>,
	settings: Pick<VerificationSettings, 'verificationPendingRole' | 'verificationVerifiedRole'>,
	row: Pick<VerificationMember, 'flag' | 'passedStages'>,
	stages: ReadonlyArray<Pick<VerificationStage, 'id' | 'roleId'>>
): boolean {
	if (row.flag === null) {
		return false;
	}

	const pending = settings.verificationPendingRole;
	const verified = settings.verificationVerifiedRole;
	// One role that is both is held by every member who waits, so only losing it says something:
	if (pending !== null && pending === verified) {
		return !roleIds.includes(pending);
	}
	const givenByStage = stages.some((stage) => stage.roleId === verified && row.passedStages.includes(stage.id));
	return (pending !== null && !roleIds.includes(pending)) || (verified !== null && !givenByStage && roleIds.includes(verified));
}

/**
 * What an answer of a member does to their row:
 * - `Pass`: the answer is right.
 * - `Wrong`: it is not, and they have `attemptsLeft` more.
 * - `Fail`: it is not, and it was their last attempt.
 */
export type VerificationAnswerOutcome =
	| { readonly kind: 'Pass' }
	| { readonly kind: 'Wrong'; readonly attemptsLeft: number }
	| { readonly kind: 'Fail' };

/**
 * Decides what an answer does, from the attempts the row had before it.
 */
export function decideVerificationAnswer(
	stage: Pick<VerificationStage, 'maxAttempts'>,
	row: Pick<VerificationMember, 'attempts'>,
	correct: boolean
): VerificationAnswerOutcome {
	if (correct) {
		return { kind: 'Pass' };
	}

	const attempts = row.attempts + 1;
	return attempts >= stage.maxAttempts ? { kind: 'Fail' } : { kind: 'Wrong', attemptsLeft: stage.maxAttempts - attempts };
}

/**
 * When the time limit of a member's stage runs out, in milliseconds since the epoch, or `null` when it has none, or
 * did not start yet.
 */
export function getVerificationDeadline(stage: Pick<VerificationStage, 'timeLimit'>, row: Pick<VerificationMember, 'stageStartedAt'>): number | null {
	return stage.timeLimit === 0 || row.stageStartedAt === null ? null : row.stageStartedAt + stage.timeLimit * 1000;
}

/**
 * Whether the time limit of a member's stage ran out.
 */
export function isVerificationExpired(
	stage: Pick<VerificationStage, 'timeLimit'>,
	row: Pick<VerificationMember, 'stageStartedAt'>,
	now: number
): boolean {
	const deadline = getVerificationDeadline(stage, row);
	return deadline !== null && now >= deadline;
}

/**
 * Why a member failed a stage: too many wrong answers, or the time limit ran out.
 */
export type VerificationFailureReason = 'Attempts' | 'TimeLimit';

/**
 * Why a member who waits on a stage fails it now, `null` when they can still pass it.
 *
 * @remarks A member who used every attempt still waits when Discord refused the failure action: the row is resolved
 * only once the action is taken, so it can be tried again. Such a member is never shown the challenge again.
 */
export function getVerificationFailureReason(
	stage: Pick<VerificationStage, 'maxAttempts' | 'timeLimit'>,
	row: Pick<VerificationMember, 'attempts' | 'stageStartedAt'>,
	now: number
): VerificationFailureReason | null {
	if (row.attempts >= stage.maxAttempts) {
		return 'Attempts';
	}
	return isVerificationExpired(stage, row, now) ? 'TimeLimit' : null;
}

/**
 * The emojis an `Emoji` stage picks from, with the name the member is asked for.
 */
export const VerificationEmojis = [
	{ emoji: '🍎', name: 'apple' },
	{ emoji: '🐶', name: 'dog' },
	{ emoji: '🚗', name: 'car' },
	{ emoji: '🌙', name: 'moon' },
	{ emoji: '⚽', name: 'ball' },
	{ emoji: '🎵', name: 'note' },
	{ emoji: '🌵', name: 'cactus' },
	{ emoji: '🍕', name: 'pizza' },
	{ emoji: '🐟', name: 'fish' },
	{ emoji: '🔑', name: 'key' }
] as const;

export type VerificationEmoji = (typeof VerificationEmojis)[number];

/**
 * How many buttons an `Emoji` stage shows.
 */
export const VerificationEmojiOptions = 5;

/**
 * The emoji challenge of a member at a stage and an attempt: the emoji they are asked for, and the buttons, in order.
 *
 * @remarks It follows from the row, its stage and the attempt alone, so the click is checked on any process without storing
 * anything, and every wrong answer shows new buttons.
 */
export function getVerificationEmojiChallenge(row: Pick<VerificationMember, 'id' | 'stageId' | 'attempts'>): {
	target: number;
	options: Array<VerificationEmoji>;
} {
	const random = createRandom(hash(`${row.id}:${row.stageId}:${row.attempts}`));
	const pool = [...VerificationEmojis];
	for (let index = pool.length - 1; index > 0; index--) {
		const other = Math.floor(random() * (index + 1));
		[pool[index], pool[other]] = [pool[other], pool[index]];
	}

	const options = pool.slice(0, VerificationEmojiOptions);
	return { target: Math.floor(random() * options.length), options };
}

function hash(text: string): number {
	let value = 0x81_1c_9d_c5;
	for (let index = 0; index < text.length; index++) {
		value ^= text.charCodeAt(index);
		value = Math.imul(value, 0x01_00_01_93);
	}
	return value >>> 0;
}

function createRandom(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d_2b_79_f5) >>> 0;
		let value = state;
		value = Math.imul(value ^ (value >>> 15), value | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
	};
}
