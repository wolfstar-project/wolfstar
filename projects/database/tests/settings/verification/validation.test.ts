import type { VerificationStageInput } from '../../../src/settings/verification/types.js';
import {
	isVerificationAnswerCorrect,
	moveVerificationStage,
	normalizeVerificationStageInput,
	sortVerificationStages,
	validateVerificationStage
} from '../../../src/settings/verification/validation.js';
import type { VerificationStageContext } from '../../../src/settings/verification/validation.js';

const button: VerificationStageInput = {
	name: 'Rules',
	enabled: true,
	audience: 'Everyone',
	trigger: 'Join',
	challenge: 'Button',
	question: null,
	answers: [],
	maxAttempts: 3,
	timeLimit: 600,
	roleId: null,
	failureAction: 'None',
	failureTimeout: null
};

const question: VerificationStageInput = { ...button, name: 'Quiz', challenge: 'Question', question: 'What is rule 1?', answers: ['Be kind'] };

const fresh: VerificationStageContext = { others: [], creating: true, previousChallenge: null, captchaAvailable: false };

describe('validateVerificationStage', () => {
	test('GIVEN a button stage THEN it can be saved', () => {
		expect(validateVerificationStage(button, fresh)).toEqual([]);
	});

	test('GIVEN an empty name or one of 33 characters THEN it is refused', () => {
		expect(validateVerificationStage({ ...button, name: '' }, fresh)).toEqual(['NameLength']);
		expect(validateVerificationStage({ ...button, name: 'a'.repeat(33) }, fresh)).toEqual(['NameLength']);
		expect(validateVerificationStage({ ...button, name: 'a'.repeat(32) }, fresh)).toEqual([]);
	});

	test('GIVEN the name of another stage in another case THEN it is taken', () => {
		expect(validateVerificationStage(button, { ...fresh, others: [{ name: 'RULES', challenge: 'Button' }] })).toEqual(['NameTaken']);
	});

	test('GIVEN a seventh stage THEN it is refused, but a sixth one is not', () => {
		const others = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `Stage ${index}`, challenge: 'Button' as const }));
		expect(validateVerificationStage(button, { ...fresh, others: others(5) })).toEqual([]);
		expect(validateVerificationStage(button, { ...fresh, others: others(6) })).toEqual(['TooManyStages']);
		// Editing one of six stages adds none:
		expect(validateVerificationStage(button, { ...fresh, others: others(6), creating: false })).toEqual([]);
	});

	test('GIVEN a question stage THEN it needs a question of 200 characters at most and 1 to 5 answers of 100 at most', () => {
		expect(validateVerificationStage(question, fresh)).toEqual([]);
		expect(validateVerificationStage({ ...question, question: null }, fresh)).toEqual(['QuestionRequired']);
		expect(validateVerificationStage({ ...question, question: 'a'.repeat(201) }, fresh)).toEqual(['QuestionLength']);
		expect(validateVerificationStage({ ...question, answers: [] }, fresh)).toEqual(['AnswersCount']);
		expect(validateVerificationStage({ ...question, answers: ['1', '2', '3', '4', '5', '6'] }, fresh)).toEqual(['AnswersCount']);
		expect(validateVerificationStage({ ...question, answers: ['a'.repeat(101)] }, fresh)).toEqual(['AnswerLength']);
	});

	test('GIVEN another challenge with a question or answers THEN it is refused', () => {
		expect(validateVerificationStage({ ...button, question: 'Why?' }, fresh)).toEqual(['QuestionNotAllowed']);
		expect(validateVerificationStage({ ...button, challenge: 'Emoji', answers: ['yes'] }, fresh)).toEqual(['QuestionNotAllowed']);
	});

	test('GIVEN attempts or a time limit out of range THEN they are refused', () => {
		expect(validateVerificationStage({ ...button, maxAttempts: 0 }, fresh)).toEqual(['MaxAttempts']);
		expect(validateVerificationStage({ ...button, maxAttempts: 6 }, fresh)).toEqual(['MaxAttempts']);
		expect(validateVerificationStage({ ...button, timeLimit: 0 }, fresh)).toEqual([]);
		expect(validateVerificationStage({ ...button, timeLimit: 604_800 }, fresh)).toEqual([]);
		expect(validateVerificationStage({ ...button, timeLimit: 59 }, fresh)).toEqual(['TimeLimit']);
		expect(validateVerificationStage({ ...button, timeLimit: 604_801 }, fresh)).toEqual(['TimeLimit']);
	});

	test('GIVEN a failure timeout THEN it is set if and only if the action is Timeout', () => {
		expect(validateVerificationStage({ ...button, failureAction: 'Timeout', failureTimeout: 3600 }, fresh)).toEqual([]);
		expect(validateVerificationStage({ ...button, failureAction: 'Timeout' }, fresh)).toEqual(['FailureTimeoutRequired']);
		expect(validateVerificationStage({ ...button, failureAction: 'Timeout', failureTimeout: 59 }, fresh)).toEqual(['FailureTimeout']);
		expect(validateVerificationStage({ ...button, failureAction: 'Timeout', failureTimeout: 2_419_201 }, fresh)).toEqual(['FailureTimeout']);
		expect(validateVerificationStage({ ...button, failureAction: 'Kick', failureTimeout: 3600 }, fresh)).toEqual(['FailureTimeoutNotAllowed']);
	});

	test('GIVEN a second trust stage THEN it is refused, and the one there is can be edited', () => {
		const trust = { ...button, name: 'Trust', challenge: 'Trust' } as const;
		expect(validateVerificationStage(trust, { ...fresh, others: [button] })).toEqual([]);
		expect(validateVerificationStage(trust, { ...fresh, others: [{ name: 'Other', challenge: 'Trust' }] })).toEqual(['TooManyTrustStages']);
		expect(validateVerificationStage(trust, { ...fresh, creating: false, others: [button], previousChallenge: 'Trust' })).toEqual([]);
	});

	test('GIVEN a trust stage THEN a member who fails it is kicked or nothing, never timed out', () => {
		const trust = { ...button, challenge: 'Trust' } as const;
		expect(validateVerificationStage({ ...trust, failureAction: 'Kick' }, fresh)).toEqual([]);
		expect(validateVerificationStage({ ...trust, failureAction: 'Timeout', failureTimeout: 3600 }, fresh)).toEqual(['FailureActionNotAllowed']);
	});

	test('GIVEN the captcha before the website serves it THEN only a new choice of it is refused', () => {
		const captcha = { ...button, challenge: 'Captcha' } as const;
		expect(validateVerificationStage(captcha, fresh)).toEqual(['CaptchaUnavailable']);
		expect(validateVerificationStage(captcha, { ...fresh, creating: false, previousChallenge: 'Button' })).toEqual(['CaptchaUnavailable']);
		// A stage that has it stays editable:
		expect(validateVerificationStage({ ...captcha, enabled: false }, { ...fresh, creating: false, previousChallenge: 'Captcha' })).toEqual([]);
		expect(validateVerificationStage(captcha, { ...fresh, captchaAvailable: true })).toEqual([]);
	});
});

describe('normalizeVerificationStageInput', () => {
	test('GIVEN spaces and empty answers THEN they are trimmed and dropped', () => {
		const normalized = normalizeVerificationStageInput({ ...question, name: '  Quiz ', question: '   ', answers: [' Be kind ', '', '  '] });
		expect(normalized).toEqual({ ...question, name: 'Quiz', question: null, answers: ['Be kind'] });
	});
});

describe('isVerificationAnswerCorrect', () => {
	test('GIVEN an answer in another case with spaces THEN it is correct', () => {
		expect(isVerificationAnswerCorrect(['Be kind', 'No spam'], '  NO SPAM ')).toBe(true);
	});

	test('GIVEN another or an empty answer THEN it is wrong', () => {
		expect(isVerificationAnswerCorrect(['Be kind'], 'Be rude')).toBe(false);
		expect(isVerificationAnswerCorrect([''], '   ')).toBe(false);
	});
});

describe('the order of the stages', () => {
	const stages = [
		{ id: '30', position: 1 },
		{ id: '10', position: 0 },
		{ id: '20', position: 1 }
	];

	test('GIVEN stages THEN they run by position, then by ID', () => {
		expect(sortVerificationStages(stages).map((stage) => stage.id)).toEqual(['10', '20', '30']);
	});

	test('GIVEN a stage moved up or down THEN every stage is in its new order', () => {
		expect(moveVerificationStage(stages, '30', -1)).toEqual(['10', '30', '20']);
		expect(moveVerificationStage(stages, '10', 1)).toEqual(['20', '10', '30']);
	});

	test('GIVEN the first stage moved up THEN it stays first', () => {
		expect(moveVerificationStage(stages, '10', -1)).toEqual(['10', '20', '30']);
	});

	test('GIVEN a stage that is not there THEN there is no order', () => {
		expect(moveVerificationStage(stages, '99', 1)).toBeNull();
	});
});
