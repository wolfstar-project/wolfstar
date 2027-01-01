import {
	canHoldFlaggedMembers,
	canStartStage,
	canVerificationHold,
	decideVerificationAnswer,
	getApplicableStages,
	getCurrentStage,
	getVerificationDeadline,
	getVerificationEmojiChallenge,
	getVerificationFailureReason,
	isLetInByHand,
	isOfCurrentStay,
	isVerificationExpired,
	VerificationEmojiOptions
} from '#lib/verification/flow';
import { createStage, flag, pendingRole, settings, verifiedRole } from './fixtures';

const ids = (stages: ReadonlyArray<{ id: string }>) => stages.map((stage) => stage.id);
const fresh = { flag: null, passedStages: [], stageId: null };

describe('getApplicableStages', () => {
	test('GIVEN stages out of order THEN they run by position, then by ID', () => {
		const stages = [createStage('10', { position: 1 }), createStage('9', { position: 1 }), createStage('3', { position: 0 })];
		expect(ids(getApplicableStages(stages, false))).toEqual(['3', '9', '10']);
	});

	test('GIVEN a stage for the flagged members THEN only they pass it, next to the ones for everybody', () => {
		const stages = [createStage('1'), createStage('2', { audience: 'Flagged' }), createStage('3', { enabled: false })];
		expect(ids(getApplicableStages(stages, false))).toEqual(['1']);
		expect(ids(getApplicableStages(stages, true))).toEqual(['1', '2']);
	});
});

describe('getCurrentStage', () => {
	const stages = [createStage('1'), createStage('2'), createStage('3')];

	test('GIVEN a new member THEN the first stage is theirs, and none when there is none', () => {
		expect(getCurrentStage(stages, fresh)?.id).toBe('1');
		expect(getCurrentStage([createStage('1', { enabled: false })], fresh)).toBeNull();
		expect(getCurrentStage([createStage('1', { audience: 'Flagged' })], fresh)).toBeNull();
	});

	test('GIVEN passed stages THEN the first one left is theirs, whatever the order they were passed in', () => {
		expect(getCurrentStage(stages, { ...fresh, passedStages: ['1'] })?.id).toBe('2');
		expect(getCurrentStage(stages, { ...fresh, passedStages: ['2'] })?.id).toBe('1');
		expect(getCurrentStage(stages, { ...fresh, passedStages: ['3', '1', '2'] })).toBeNull();
	});

	test('GIVEN a stage moved before the one the member is on THEN they stay where they are', () => {
		const moved = [createStage('2', { position: 0 }), createStage('1', { position: 1 })];
		expect(getCurrentStage(moved, { ...fresh, stageId: '1' })?.id).toBe('1');
	});

	test('GIVEN the stage of the member deleted, disabled or kept for the flagged ones THEN they go to the first one left', () => {
		const at = { ...fresh, stageId: '1' };
		expect(getCurrentStage([createStage('2'), createStage('3')], at)?.id).toBe('2');
		expect(getCurrentStage([createStage('1', { enabled: false }), createStage('2')], at)?.id).toBe('2');
		expect(getCurrentStage([createStage('1', { audience: 'Flagged' })], at)).toBeNull();
	});
});

describe('canVerificationHold', () => {
	test('GIVEN an enabled stage for the flagged members THEN they can be held, but not while the module is off', () => {
		const stages = [createStage('1'), createStage('2', { audience: 'Flagged' })];
		expect(canHoldFlaggedMembers(stages)).toBe(true);
		expect(canVerificationHold({ settings, stages })).toBe(true);
		expect(canVerificationHold({ settings: { verificationEnabled: false }, stages })).toBe(false);
		expect(canHoldFlaggedMembers([createStage('1'), createStage('2', { audience: 'Flagged', enabled: false })])).toBe(false);
	});
});

describe('canStartStage', () => {
	test('GIVEN a NativeOnboarding stage THEN it starts only once the member completed the onboarding of Discord', () => {
		expect(canStartStage({ trigger: 'NativeOnboarding' }, false)).toBe(false);
		expect(canStartStage({ trigger: 'NativeOnboarding' }, true)).toBe(true);
		expect(canStartStage({ trigger: 'Join' }, false)).toBe(true);
	});
});

describe('isOfCurrentStay', () => {
	test('GIVEN a row of before the join THEN it is of an earlier stay, but for the clocks that differ', () => {
		expect(isOfCurrentStay({ createdAt: 1000 }, 60_000)).toBe(false);
		expect(isOfCurrentStay({ createdAt: 59_000 }, 60_000)).toBe(true);
		expect(isOfCurrentStay({ createdAt: 61_000 }, 60_000)).toBe(true);
	});

	test('GIVEN no join time THEN the row is taken as it is', () => {
		expect(isOfCurrentStay({ createdAt: 1 }, null)).toBe(true);
	});
});

describe('isLetInByHand', () => {
	const flagged = { flag, passedStages: [] };

	test('GIVEN a flagged member who lost the pending role, or got the verified one THEN they were let in', () => {
		expect(isLetInByHand([pendingRole], settings, flagged, [])).toBe(false);
		expect(isLetInByHand([], settings, flagged, [])).toBe(true);
		expect(isLetInByHand([pendingRole, verifiedRole], settings, flagged, [])).toBe(true);
	});

	test('GIVEN a member no rule flagged THEN the roles say nothing, they never had them', () => {
		expect(isLetInByHand([], settings, { flag: null, passedStages: [] }, [])).toBe(false);
		expect(isLetInByHand([verifiedRole], settings, { flag: null, passedStages: [] }, [])).toBe(false);
	});

	test('GIVEN no role set THEN nothing says so', () => {
		expect(isLetInByHand([], { verificationPendingRole: null, verificationVerifiedRole: null }, flagged, [])).toBe(false);
	});

	test('GIVEN a stage they passed that gives the verified role THEN holding it says nothing', () => {
		const stages = [createStage('1', { roleId: verifiedRole })];
		const roles = [pendingRole, verifiedRole];
		expect(isLetInByHand(roles, settings, { flag, passedStages: ['1'] }, stages)).toBe(false);
		expect(isLetInByHand(roles, settings, flagged, stages)).toBe(true);
	});

	test('GIVEN one role that is both THEN only losing it says so', () => {
		const same = { verificationPendingRole: pendingRole, verificationVerifiedRole: pendingRole };
		expect(isLetInByHand([pendingRole], same, flagged, [])).toBe(false);
		expect(isLetInByHand([], same, flagged, [])).toBe(true);
	});
});

describe('decideVerificationAnswer', () => {
	test('GIVEN a right answer THEN the member passes', () => {
		expect(decideVerificationAnswer({ maxAttempts: 3 }, { attempts: 2 }, true)).toEqual({ kind: 'Pass' });
	});

	test('GIVEN wrong answers THEN the attempts count down, and the last one fails', () => {
		expect(decideVerificationAnswer({ maxAttempts: 3 }, { attempts: 0 }, false)).toEqual({ kind: 'Wrong', attemptsLeft: 2 });
		expect(decideVerificationAnswer({ maxAttempts: 3 }, { attempts: 1 }, false)).toEqual({ kind: 'Wrong', attemptsLeft: 1 });
		expect(decideVerificationAnswer({ maxAttempts: 3 }, { attempts: 2 }, false)).toEqual({ kind: 'Fail' });
		expect(decideVerificationAnswer({ maxAttempts: 1 }, { attempts: 0 }, false)).toEqual({ kind: 'Fail' });
	});
});

describe('the time limit', () => {
	test('GIVEN a time limit THEN it runs out once its seconds passed since the stage started', () => {
		expect(isVerificationExpired({ timeLimit: 60 }, { stageStartedAt: 0 }, 59_999)).toBe(false);
		expect(isVerificationExpired({ timeLimit: 60 }, { stageStartedAt: 0 }, 60_000)).toBe(true);
	});

	test('GIVEN no time limit, or a stage that did not start THEN it never runs out', () => {
		expect(getVerificationDeadline({ timeLimit: 0 }, { stageStartedAt: 0 })).toBeNull();
		expect(getVerificationDeadline({ timeLimit: 60 }, { stageStartedAt: null })).toBeNull();
		expect(isVerificationExpired({ timeLimit: 60 }, { stageStartedAt: null }, Number.MAX_SAFE_INTEGER)).toBe(false);
	});
});

describe('getVerificationFailureReason', () => {
	test('GIVEN a member with attempts left and time left THEN nothing fails them', () => {
		expect(getVerificationFailureReason({ maxAttempts: 3, timeLimit: 60 }, { attempts: 2, stageStartedAt: 0 }, 59_999)).toBeNull();
	});

	test('GIVEN a member whose time ran out THEN they fail by the time limit', () => {
		expect(getVerificationFailureReason({ maxAttempts: 3, timeLimit: 60 }, { attempts: 0, stageStartedAt: 0 }, 60_000)).toBe('TimeLimit');
	});

	test('GIVEN a member who used every attempt, whose failure action did not go through THEN they still fail by the attempts', () => {
		expect(getVerificationFailureReason({ maxAttempts: 3, timeLimit: 0 }, { attempts: 3, stageStartedAt: 0 }, 0)).toBe('Attempts');
	});
});

describe('getVerificationEmojiChallenge', () => {
	const row = { id: '42', stageId: '1', attempts: 0 };

	test('GIVEN the same row, stage and attempt THEN the challenge is the same, so any process checks the click', () => {
		expect(getVerificationEmojiChallenge(row)).toEqual(getVerificationEmojiChallenge({ ...row }));
	});

	test('GIVEN another stage of the same row THEN the challenge is another', () => {
		const challenges = ['1', '2', '3', '4'].map((stageId) => JSON.stringify(getVerificationEmojiChallenge({ ...row, stageId })));
		expect(new Set(challenges).size).toBeGreaterThan(1);
	});

	test('GIVEN a challenge THEN it shows distinct emojis and asks for one of them', () => {
		const { target, options } = getVerificationEmojiChallenge({ ...row, attempts: 1 });
		expect(options).toHaveLength(VerificationEmojiOptions);
		expect(new Set(options.map((option) => option.emoji)).size).toBe(VerificationEmojiOptions);
		expect(target).toBeGreaterThanOrEqual(0);
		expect(target).toBeLessThan(VerificationEmojiOptions);
	});
});
