import {
	MaximumVerificationAnswerLength,
	MaximumVerificationAnswers,
	MaximumVerificationQuestionLength,
	MaximumVerificationStageNameLength,
	MaximumVerificationStages,
	VerificationAttemptLimits,
	VerificationFailureTimeoutLimits,
	VerificationTimeLimitLimits
} from './types.js';
import type { VerificationChallenge, VerificationStage, VerificationStageInput } from './types.js';

/**
 * Why a stage cannot be saved. The website refuses the same, with the same rules.
 */
export type VerificationStageProblem =
	| 'NameLength'
	| 'NameTaken'
	| 'TooManyStages'
	| 'TooManyTrustStages'
	| 'QuestionRequired'
	| 'QuestionLength'
	| 'AnswersCount'
	| 'AnswerLength'
	| 'QuestionNotAllowed'
	| 'MaxAttempts'
	| 'TimeLimit'
	| 'FailureTimeoutRequired'
	| 'FailureTimeoutNotAllowed'
	| 'FailureTimeout'
	| 'FailureActionNotAllowed'
	| 'CaptchaUnavailable';

/**
 * Trims what an editor typed: the name, the question and every answer, and drops the answers left empty.
 */
export function normalizeVerificationStageInput(input: VerificationStageInput): VerificationStageInput {
	const question = input.question?.trim() ?? '';
	return {
		...input,
		name: input.name.trim(),
		question: question.length === 0 ? null : question,
		answers: input.answers.map((answer) => answer.trim()).filter((answer) => answer.length > 0)
	};
}

/**
 * Whether two names of stages are the same whatever their case, as the unique index of the table compares them.
 */
export function isSameVerificationStageName(a: string, b: string): boolean {
	return a.toLowerCase() === b.toLowerCase();
}

/**
 * What else a stage is checked against.
 */
export interface VerificationStageContext {
	/** The other stages of the guild: the stage being edited is left out. */
	readonly others: ReadonlyArray<Pick<VerificationStage, 'name' | 'challenge'>>;
	/** Whether the stage is new, which counts it against the most stages a guild has. */
	readonly creating: boolean;
	/** The challenge the stage has now, `null` for a new one: a stage that has a challenge may keep it. */
	readonly previousChallenge: VerificationChallenge | null;
	/** Whether the website serves the `Captcha` challenge yet. */
	readonly captchaAvailable: boolean;
}

/**
 * Checks a stage an editor wants to save, normalized with {@linkcode normalizeVerificationStageInput}.
 *
 * @returns Every problem it has, none when it can be saved.
 */
export function validateVerificationStage(input: VerificationStageInput, context: VerificationStageContext): Array<VerificationStageProblem> {
	const problems: Array<VerificationStageProblem> = [];
	if (input.name.length < 1 || input.name.length > MaximumVerificationStageNameLength) {
		problems.push('NameLength');
	}
	if (context.others.some((stage) => isSameVerificationStageName(stage.name, input.name))) {
		problems.push('NameTaken');
	}
	if (context.creating && context.others.length >= MaximumVerificationStages) {
		problems.push('TooManyStages');
	}

	problems.push(...validateChallenge(input, context));

	if (!isWithin(input.maxAttempts, VerificationAttemptLimits)) {
		problems.push('MaxAttempts');
	}
	if (input.timeLimit !== 0 && !isWithin(input.timeLimit, VerificationTimeLimitLimits)) {
		problems.push('TimeLimit');
	}

	// The page of a `Trust` stage is for an account the guild does not trust: keeping it, timed out, is not one of the choices.
	if (input.challenge === 'Trust' && input.failureAction === 'Timeout') {
		problems.push('FailureActionNotAllowed');
	}

	if (input.failureAction === 'Timeout') {
		if (input.failureTimeout === null) {
			problems.push('FailureTimeoutRequired');
		} else if (!isWithin(input.failureTimeout, VerificationFailureTimeoutLimits)) {
			problems.push('FailureTimeout');
		}
	} else if (input.failureTimeout !== null) {
		problems.push('FailureTimeoutNotAllowed');
	}

	return problems;
}

function validateChallenge(input: VerificationStageInput, context: VerificationStageContext): Array<VerificationStageProblem> {
	const problems: Array<VerificationStageProblem> = [];
	if (input.challenge === 'Trust' && context.others.some((stage) => stage.challenge === 'Trust')) {
		problems.push('TooManyTrustStages');
	}
	// Only a new choice of the captcha is refused: a stage that has it stays editable, and can be switched off.
	if (input.challenge === 'Captcha' && context.previousChallenge !== 'Captcha' && !context.captchaAvailable) {
		problems.push('CaptchaUnavailable');
	}

	if (input.challenge !== 'Question') {
		if (input.question !== null || input.answers.length > 0) {
			problems.push('QuestionNotAllowed');
		}
		return problems;
	}

	if (input.question === null) {
		problems.push('QuestionRequired');
	} else if (input.question.length > MaximumVerificationQuestionLength) {
		problems.push('QuestionLength');
	}
	if (input.answers.length < 1 || input.answers.length > MaximumVerificationAnswers) {
		problems.push('AnswersCount');
	}
	if (input.answers.some((answer) => answer.length > MaximumVerificationAnswerLength)) {
		problems.push('AnswerLength');
	}
	return problems;
}

function isWithin(value: number, limits: { readonly minimum: number; readonly maximum: number }) {
	return Number.isSafeInteger(value) && value >= limits.minimum && value <= limits.maximum;
}

/**
 * Whether a member's answer to a `Question` stage is one of its answers, whatever the case after trimming.
 */
export function isVerificationAnswerCorrect(answers: ReadonlyArray<string>, answer: string): boolean {
	const given = answer.trim().toLowerCase();
	return given.length > 0 && answers.some((expected) => expected.trim().toLowerCase() === given);
}

/**
 * Sorts stages in the order they run: by position, then by ID.
 */
export function sortVerificationStages<Stage extends Pick<VerificationStage, 'id' | 'position'>>(stages: ReadonlyArray<Stage>): Array<Stage> {
	return [...stages].sort((a, b) => a.position - b.position || compareIds(a.id, b.id));
}

function compareIds(a: string, b: string) {
	const left = BigInt(a);
	const right = BigInt(b);
	return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The IDs of the stages once one moves by an offset, in their new order: a stage at an end stays there.
 *
 * @returns The order, `null` when no stage has that ID.
 */
export function moveVerificationStage(
	stages: ReadonlyArray<Pick<VerificationStage, 'id' | 'position'>>,
	stageId: string,
	offset: number
): Array<string> | null {
	const order = sortVerificationStages(stages).map((stage) => stage.id);
	const from = order.indexOf(stageId);
	if (from === -1) {
		return null;
	}

	const to = Math.min(Math.max(from + offset, 0), order.length - 1);
	order.splice(from, 1);
	order.splice(to, 0, stageId);
	return order;
}
