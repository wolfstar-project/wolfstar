import { getAntiRaidResponse } from '#lib/moderation/antiraid/render';
import { createAntiRaidRule } from '#lib/moderation/antiraid/rule';
import { planVerificationActions } from '#lib/verification/plan';

describe('the rule of the raid mode in the plan of the verification', () => {
	const options = { canHold: true, directMessage: false };

	test('GIVEN a guild that can hold the flagged members THEN the member is held and told', () => {
		const rule = createAntiRaidRule('1', { antiRaidKickMembers: false }, 0);
		expect(planVerificationActions([rule], options)).toMatchObject({
			stop: { kind: 'Verify', rule },
			directMessage: true,
			noFlaggedStage: false
		});
	});

	test('GIVEN a guild that cannot hold them THEN the member is not stopped and the log says why', () => {
		const rule = createAntiRaidRule('1', { antiRaidKickMembers: false }, 0);
		expect(planVerificationActions([rule], { ...options, canHold: false })).toMatchObject({
			stop: { kind: 'None' },
			noFlaggedStage: true
		});
	});

	test('GIVEN kick members on THEN the member is kicked whether the guild can hold them or not', () => {
		const rule = createAntiRaidRule('1', { antiRaidKickMembers: true }, 0);
		expect(planVerificationActions([rule], options).stop).toMatchObject({ kind: 'Kick' });
		expect(planVerificationActions([rule], { ...options, canHold: false }).stop).toMatchObject({ kind: 'Kick' });
	});
});

describe('getAntiRaidResponse', () => {
	test('GIVEN each setting THEN the response is what the plan does', () => {
		expect(getAntiRaidResponse({ antiRaidKickMembers: true }, false)).toBe('Kick');
		expect(getAntiRaidResponse({ antiRaidKickMembers: false }, true)).toBe('Verify');
		expect(getAntiRaidResponse({ antiRaidKickMembers: false }, false)).toBe('VerifyOff');
	});
});
