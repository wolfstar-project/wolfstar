import { getAntiRaidResponseLines } from '#lib/moderation/antiraid/render';
import type { Translator } from '#lib/structures/commands/utils';

// The translator writes the key with its options, so a test reads what was asked for:
const t: Translator = (key, options) =>
	options === undefined
		? key
		: `${key}(${Object.entries(options)
				.map(([name, value]) => `${name}=${String(value)}`)
				.join(',')})`;

describe('getAntiRaidResponseLines', () => {
	test('GIVEN no step ran THEN the message has no line for them', () => {
		expect(getAntiRaidResponseLines(t, [], 'start')).toEqual([]);
	});

	test('GIVEN the steps of a start THEN each says what was changed, what failed and why one could not run', () => {
		const lines = getAntiRaidResponseLines(
			t,
			[
				{ step: 'NativeBlock', outcome: { kind: 'Done' } },
				{ step: 'Verification', outcome: { kind: 'Blocked', block: { kind: 'MissingPermission', permission: 'ManageGuild' } } },
				{ step: 'Lockdown', outcome: { kind: 'Channels', done: 2, already: 0, failed: 1 } },
				{ step: 'Slowmode', outcome: { kind: 'Failed' } }
			],
			'start'
		);

		expect(lines).toEqual([
			'**events/anti-raid:responseStartTitle**',
			'- **events/anti-raid:stepNativeBlock**: events/anti-raid:startNativeBlockDone',
			'- **events/anti-raid:stepVerification**: events/anti-raid:missingPermission(permission=permissions:ManageGuild)',
			'- **events/anti-raid:stepLockdown**: events/anti-raid:startChannels(done=2,already=0,failed=1)',
			'- **events/anti-raid:stepSlowmode**: events/anti-raid:startFailed'
		]);
	});

	test('GIVEN the steps of an end THEN they say what was given back', () => {
		expect(
			getAntiRaidResponseLines(
				t,
				[
					{ step: 'Verification', outcome: { kind: 'Done' } },
					{ step: 'NativeBlock', outcome: { kind: 'Already' } }
				],
				'end'
			)
		).toEqual([
			'**events/anti-raid:responseEndTitle**',
			'- **events/anti-raid:stepVerification**: events/anti-raid:endDone',
			'- **events/anti-raid:stepNativeBlock**: events/anti-raid:endAlready'
		]);
	});
});
