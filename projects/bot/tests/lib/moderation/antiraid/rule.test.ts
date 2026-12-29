import { createAntiRaidRule } from '#lib/moderation/antiraid/rule';
import { getAntiRaidResponse } from '#lib/moderation/antiraid/render';
import { planJoinGuardActions } from '#lib/moderation/joinguard/plan';

describe('the rule of the raid mode in the plan of the Join Guard', () => {
	const checkpoint = { joinGuardCheckpoint: true, joinGuardDirectMessage: false };

	test('GIVEN the checkpoint on THEN the member is held there and told', () => {
		const rule = createAntiRaidRule('1', { antiRaidKickMembers: false }, 0);
		expect(planJoinGuardActions([rule], checkpoint)).toMatchObject({
			stop: { kind: 'Checkpoint', rule },
			directMessage: true,
			checkpointOff: false
		});
	});

	test('GIVEN the checkpoint off THEN the member is not stopped and the guard says why', () => {
		const rule = createAntiRaidRule('1', { antiRaidKickMembers: false }, 0);
		expect(planJoinGuardActions([rule], { ...checkpoint, joinGuardCheckpoint: false })).toMatchObject({
			stop: { kind: 'None' },
			checkpointOff: true
		});
	});

	test('GIVEN kick members on THEN the member is kicked whether the checkpoint is on or not', () => {
		const rule = createAntiRaidRule('1', { antiRaidKickMembers: true }, 0);
		expect(planJoinGuardActions([rule], checkpoint).stop).toMatchObject({ kind: 'Kick' });
		expect(planJoinGuardActions([rule], { ...checkpoint, joinGuardCheckpoint: false }).stop).toMatchObject({ kind: 'Kick' });
	});
});

describe('getAntiRaidResponse', () => {
	test('GIVEN each setting THEN the response is what the plan does', () => {
		expect(getAntiRaidResponse({ antiRaidKickMembers: true }, false)).toBe('Kick');
		expect(getAntiRaidResponse({ antiRaidKickMembers: false }, true)).toBe('Checkpoint');
		expect(getAntiRaidResponse({ antiRaidKickMembers: false }, false)).toBe('CheckpointOff');
	});
});
