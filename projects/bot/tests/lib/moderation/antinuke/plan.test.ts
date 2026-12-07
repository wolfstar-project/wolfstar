import { isAntiNukeThresholdCrossed, planAntiNukeResponse, type AntiNukeExecutor } from '#lib/moderation/antinuke/plan';
import { DefaultAntiNukePolicies, type AntiNukePolicy } from 'wolfstar-database';

const policy: AntiNukePolicy = { ...DefaultAntiNukePolicies.Channels, punishment: 'StripRoles' };
const member: AntiNukeExecutor = { bot: false, problem: null, missingPermissions: [] };

describe('isAntiNukeThresholdCrossed', () => {
	test('GIVEN a count below the threshold THEN it is not crossed, and at the threshold it is', () => {
		expect(isAntiNukeThresholdCrossed({ ...policy, threshold: 4 }, 3)).toBe(false);
		expect(isAntiNukeThresholdCrossed({ ...policy, threshold: 4 }, 4)).toBe(true);
	});

	test('GIVEN a disabled policy THEN it is never crossed', () => {
		expect(isAntiNukeThresholdCrossed({ ...policy, enabled: false, threshold: 1 }, 100)).toBe(false);
	});
});

describe('planAntiNukeResponse', () => {
	test('GIVEN a member the bot can reach THEN the punishment of the policy is taken', () => {
		expect(planAntiNukeResponse(policy, member, false)).toEqual({ kind: 'Punish', punishment: 'StripRoles' });
	});

	test('GIVEN an app while the apps are not watched THEN it is only reported, with the kick it would get', () => {
		expect(planAntiNukeResponse(policy, { ...member, bot: true }, false)).toEqual({
			kind: 'Report',
			problem: 'unwatchedBot',
			punishment: 'Kick'
		});
	});

	test('GIVEN a watched app and a policy that takes roles or times out THEN it is kicked instead', () => {
		expect(planAntiNukeResponse(policy, { ...member, bot: true }, true)).toEqual({ kind: 'Punish', punishment: 'Kick' });
		expect(planAntiNukeResponse({ ...policy, punishment: 'Timeout' }, { ...member, bot: true }, true)).toEqual({
			kind: 'Punish',
			punishment: 'Kick'
		});
		expect(planAntiNukeResponse({ ...policy, punishment: 'Ban' }, { ...member, bot: true }, true)).toEqual({ kind: 'Punish', punishment: 'Ban' });
	});

	test('GIVEN who left the server THEN only a ban reaches them', () => {
		const gone: AntiNukeExecutor = { ...member, problem: 'gone' };
		expect(planAntiNukeResponse({ ...policy, punishment: 'Ban' }, gone, false)).toEqual({ kind: 'Punish', punishment: 'Ban' });
		expect(planAntiNukeResponse(policy, gone, false)).toEqual({ kind: 'Report', problem: 'gone', punishment: 'StripRoles' });
		expect(planAntiNukeResponse({ ...policy, punishment: 'Ban' }, { ...gone, missingPermissions: ['Ban'] }, false)).toEqual({
			kind: 'Report',
			problem: 'missingPermission',
			punishment: 'Ban'
		});
	});

	test('GIVEN the owner or a member above the bot THEN it is reported with why', () => {
		expect(planAntiNukeResponse(policy, { ...member, problem: 'owner' }, false)).toEqual({
			kind: 'Report',
			problem: 'owner',
			punishment: 'StripRoles'
		});
		expect(planAntiNukeResponse(policy, { ...member, problem: 'above' }, false)).toEqual({
			kind: 'Report',
			problem: 'above',
			punishment: 'StripRoles'
		});
	});

	test('GIVEN a punishment the bot lacks the permission for THEN it is reported', () => {
		expect(planAntiNukeResponse(policy, { ...member, missingPermissions: ['StripRoles'] }, false)).toEqual({
			kind: 'Report',
			problem: 'missingPermission',
			punishment: 'StripRoles'
		});
	});
});
