import { getVerificationModuleBlockers, getVerificationStageBlockers } from '#lib/verification/readiness';
import type { VerificationReadinessContext } from '#lib/verification/readiness';
import { createRule, createStage, pendingRole, settings, verifiedRole } from './fixtures';

const stage = createStage('1');

const ready: VerificationReadinessContext = {
	community: true,
	nativeOnboardingEnabled: true,
	message: 'Button',
	roles: new Map([
		['10', { managed: false, belowBot: true }],
		['11', { managed: true, belowBot: true }],
		['12', { managed: false, belowBot: false }],
		[pendingRole, { managed: false, belowBot: true }],
		[verifiedRole, { managed: false, belowBot: true }]
	]),
	permissions: { manageRoles: true, kickMembers: true, moderateMembers: true },
	captchaAvailable: false
};

describe('getVerificationStageBlockers', () => {
	test('GIVEN everything in place THEN the stage is ready', () => {
		expect(getVerificationStageBlockers({ ...stage, roleId: '10', failureAction: 'Kick' }, ready)).toEqual([]);
	});

	test('GIVEN a NativeOnboarding stage in a server with no Community nor Discord onboarding THEN both are said', () => {
		const native = { ...stage, trigger: 'NativeOnboarding' } as const;
		expect(getVerificationStageBlockers(native, { ...ready, community: false, nativeOnboardingEnabled: false })).toEqual([
			'NoCommunity',
			'NativeOnboardingOff'
		]);
		// A Join stage needs neither:
		expect(getVerificationStageBlockers(stage, { ...ready, community: false, nativeOnboardingEnabled: false })).toEqual([]);
	});

	test('GIVEN no verification message THEN every stage is blocked', () => {
		expect(getVerificationStageBlockers(stage, { ...ready, message: 'None' })).toEqual(['NoMessage']);
	});

	test('GIVEN the message of the old Join Guard, which only links to the website THEN the stages that need the button are blocked', () => {
		const link = { ...ready, message: 'Link', captchaAvailable: true } as const;
		expect(getVerificationStageBlockers(stage, link)).toEqual(['OldMessage']);
		expect(getVerificationStageBlockers({ ...stage, challenge: 'Trust' }, link)).toEqual([]);
		expect(getVerificationStageBlockers({ ...stage, challenge: 'Captcha' }, link)).toEqual([]);
	});

	test('GIVEN a role that is gone, managed or too high THEN it is said', () => {
		expect(getVerificationStageBlockers({ ...stage, roleId: '99' }, ready)).toEqual(['RoleMissing']);
		expect(getVerificationStageBlockers({ ...stage, roleId: '11' }, ready)).toEqual(['RoleManaged']);
		expect(getVerificationStageBlockers({ ...stage, roleId: '12' }, ready)).toEqual(['RoleTooHigh']);
	});

	test('GIVEN a permission the stage needs missing THEN it is said', () => {
		const none = { ...ready, permissions: { manageRoles: false, kickMembers: false, moderateMembers: false } };
		expect(getVerificationStageBlockers({ ...stage, roleId: '10' }, none)).toEqual(['MissingManageRoles']);
		expect(getVerificationStageBlockers({ ...stage, failureAction: 'Kick' }, none)).toEqual(['MissingKickMembers']);
		expect(getVerificationStageBlockers({ ...stage, failureAction: 'Timeout', failureTimeout: 600 }, none)).toEqual(['MissingModerateMembers']);
		expect(getVerificationStageBlockers(stage, none)).toEqual([]);
	});

	test('GIVEN a captcha stage before the website serves it THEN it is blocked', () => {
		expect(getVerificationStageBlockers({ ...stage, challenge: 'Captcha' }, ready)).toEqual(['CaptchaUnavailable']);
		expect(getVerificationStageBlockers({ ...stage, challenge: 'Captcha' }, { ...ready, captchaAvailable: true })).toEqual([]);
	});
});

describe('getVerificationModuleBlockers', () => {
	const rules = [createRule({ verify: true })];
	const stages = [createStage('1', { audience: 'Flagged' })];

	test('GIVEN a stage for the flagged members and roles the bot manages THEN nothing keeps the module from holding them', () => {
		expect(getVerificationModuleBlockers({ settings, rules, stages }, ready)).toEqual([]);
	});

	test('GIVEN rules that flag and no stage for the flagged members THEN it is said', () => {
		expect(getVerificationModuleBlockers({ settings, rules, stages: [createStage('1')] }, ready)).toEqual(['NoFlaggedStage']);
	});

	test('GIVEN no rule that flags THEN nothing is said, whatever the stages and the roles', () => {
		const broken = { ...settings, verificationVerifiedRole: pendingRole };
		expect(getVerificationModuleBlockers({ settings: broken, rules: [createRule({ verify: true, enabled: false })], stages: [] }, ready)).toEqual(
			[]
		);
		expect(getVerificationModuleBlockers({ settings: broken, rules: [createRule({ hardAction: 'Kick' })], stages: [] }, ready)).toEqual([]);
	});

	test('GIVEN one role that is both, or roles the bot cannot manage THEN they are said', () => {
		const same = { ...settings, verificationVerifiedRole: pendingRole };
		expect(getVerificationModuleBlockers({ settings: same, rules, stages }, ready)).toEqual(['SameRoles']);

		const high = { verificationPendingRole: '12', verificationVerifiedRole: '99' };
		expect(getVerificationModuleBlockers({ settings: high, rules, stages }, ready)).toEqual(['PendingRole', 'VerifiedRole']);
	});
});
