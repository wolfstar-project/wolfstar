import { planVerificationActions } from '#lib/verification/plan';
import { createRule } from './fixtures';

const on = { canHold: true, directMessage: true };

describe('planVerificationActions', () => {
	test('GIVEN a ban and a kick THEN the ban wins, and the member is neither held nor given a role', () => {
		const kick = createRule({ id: '1', name: 'Kick', hardAction: 'Kick', roleId: '100' });
		const ban = createRule({ id: '2', name: 'Ban', hardAction: 'Ban' });
		const flags = createRule({ id: '3', name: 'Check', verify: true });

		const plan = planVerificationActions([kick, ban, flags], on);

		expect(plan.stop).toEqual({ kind: 'Ban', rule: ban });
		expect(plan.roles).toEqual([]);
		expect(plan.noFlaggedStage).toBe(false);
	});

	test('GIVEN a kick and a rule that flags THEN the kick wins', () => {
		const kick = createRule({ id: '1', hardAction: 'Kick' });
		expect(planVerificationActions([createRule({ id: '2', verify: true }), kick], on).stop).toEqual({ kind: 'Kick', rule: kick });
	});

	test('GIVEN rules that flag THEN the first one decides it', () => {
		const first = createRule({ id: '1', name: 'First', verify: true });
		const plan = planVerificationActions([first, createRule({ id: '2', verify: true })], on);

		expect(plan.stop).toEqual({ kind: 'Verify', rule: first });
	});

	test('GIVEN a guild with no stage for the flagged members THEN nobody is held, and the log is told', () => {
		const plan = planVerificationActions([createRule({ verify: true })], { ...on, canHold: false });

		expect(plan.stop).toEqual({ kind: 'None' });
		expect(plan.noFlaggedStage).toBe(true);
		expect(plan.directMessage).toBe(false);
	});

	test('GIVEN several rules THEN every role and alert runs once, an alert naming the rules of its channel', () => {
		const plan = planVerificationActions(
			[
				createRule({ id: '1', name: 'A', roleId: '100', alertChannelId: '500' }),
				createRule({ id: '2', name: 'B', roleId: '100', alertChannelId: '500' }),
				createRule({ id: '3', name: 'C', roleId: '200', alertChannelId: '600' })
			],
			on
		);

		expect(plan.roles).toEqual(['100', '200']);
		expect(plan.alerts).toEqual([
			{ channelId: '500', rules: ['A', 'B'] },
			{ channelId: '600', rules: ['C'] }
		]);
	});

	test('GIVEN the direct messages THEN one is sent when a rule asks or the member is stopped and the guild tells', () => {
		expect(planVerificationActions([createRule({ directMessage: true })], { ...on, directMessage: false }).directMessage).toBe(true);
		expect(planVerificationActions([createRule({ verify: true })], on).directMessage).toBe(true);
		expect(planVerificationActions([createRule({ verify: true })], { ...on, directMessage: false }).directMessage).toBe(false);
		expect(planVerificationActions([createRule({ roleId: '100' })], on).directMessage).toBe(false);
	});
});
