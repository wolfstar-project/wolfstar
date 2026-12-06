import {
	decodeAppealId,
	encodeAppealId,
	findAppealableCases,
	formTakesType,
	getAppealUndoActionName,
	getAppealUrl,
	isAppealable,
	MaximumAppealableWarnings,
	parseAppealCase,
	type AppealableCase
} from '#lib/moderation/appeals';
import { TypeVariation } from '#utils/moderationConstants';

describe('appeals', () => {
	const settings = { appealsEnabled: true, appealsBans: true, appealsMutes: false, appealsWarnings: false };
	const entry = (id: number, type: TypeVariation, state: 'open' | 'undo' | 'completed' | 'archived' = 'open', userId = 'u'): AppealableCase => ({
		id,
		type,
		userId,
		isUndo: () => state === 'undo',
		isCompleted: () => state === 'completed',
		isArchived: () => state === 'archived'
	});

	test('GIVEN the settings THEN only the enabled types can be appealed, and nothing when appeals are off', () => {
		expect(isAppealable(settings, TypeVariation.Ban)).toBe(true);
		expect(isAppealable(settings, TypeVariation.Mute)).toBe(false);
		expect(isAppealable(settings, TypeVariation.Warning)).toBe(false);
		expect(isAppealable({ ...settings, appealsEnabled: false }, TypeVariation.Ban)).toBe(false);
	});

	test('GIVEN a mute THEN a timeout follows it, since the mutes time the member out', () => {
		expect(isAppealable(settings, TypeVariation.Timeout)).toBe(false);
		expect(isAppealable({ ...settings, appealsMutes: true }, TypeVariation.Timeout)).toBe(true);
		expect(isAppealable({ ...settings, appealsMutes: true }, TypeVariation.Mute)).toBe(true);
	});

	test('GIVEN the warnings are enabled THEN a warning can be appealed, and undone as one', () => {
		expect(isAppealable({ ...settings, appealsWarnings: true }, TypeVariation.Warning)).toBe(true);
		expect(isAppealable({ ...settings, appealsWarnings: true }, TypeVariation.Kick)).toBe(false);
		expect(getAppealUndoActionName(TypeVariation.Warning)).toBe('warning');
	});

	test('GIVEN a form that lists the mutes THEN it takes the timeouts, and a form that lists none takes every type', () => {
		expect(formTakesType([TypeVariation.Mute], TypeVariation.Timeout)).toBe(true);
		expect(formTakesType([TypeVariation.Timeout], TypeVariation.Mute)).toBe(true);
		expect(formTakesType([TypeVariation.Mute], TypeVariation.Ban)).toBe(false);
		expect(formTakesType([TypeVariation.Warning], TypeVariation.Warning)).toBe(true);
		expect(formTakesType([], TypeVariation.Warning)).toBe(true);
	});

	test('GIVEN the cases of a member THEN the latest one in course of each type is appealable', () => {
		const cases = [
			entry(1, TypeVariation.Ban, 'completed'),
			entry(2, TypeVariation.Ban),
			entry(3, TypeVariation.Timeout, 'undo'),
			entry(4, TypeVariation.Mute)
		];

		expect(findAppealableCases(cases, 'u', settings).map((item) => item.id)).toEqual([2]);
	});

	test('GIVEN a timeout and a mute THEN they share one setting, and each keeps its own latest case', () => {
		const enabled = { ...settings, appealsMutes: true };

		expect(findAppealableCases([entry(1, TypeVariation.Timeout), entry(2, TypeVariation.Mute)], 'u', enabled).map((item) => item.id)).toEqual([
			2, 1
		]);
		// A mute that ended does not hide the timeout that still stands:
		expect(
			findAppealableCases([entry(1, TypeVariation.Timeout), entry(2, TypeVariation.Mute, 'undo')], 'u', enabled).map((item) => item.id)
		).toEqual([1]);
	});

	test('GIVEN a role mute and a later timeout that ended THEN the role mute can still be appealed', () => {
		const enabled = { ...settings, appealsMutes: true };
		const cases = [entry(1, TypeVariation.Mute), entry(2, TypeVariation.Timeout), entry(3, TypeVariation.Timeout, 'undo')];

		expect(findAppealableCases(cases, 'u', enabled).map((item) => item.id)).toEqual([1]);
	});

	test('GIVEN a warning THEN it is appealable while the guild takes warnings, until it is removed', () => {
		const enabled = { ...settings, appealsWarnings: true };

		expect(findAppealableCases([entry(1, TypeVariation.Warning)], 'u', enabled).map((item) => item.id)).toEqual([1]);
		expect(findAppealableCases([entry(1, TypeVariation.Warning, 'completed'), entry(2, TypeVariation.Warning, 'undo')], 'u', enabled)).toEqual(
			[]
		);
		expect(findAppealableCases([entry(1, TypeVariation.Warning)], 'u', settings)).toEqual([]);
	});

	test('GIVEN several warnings THEN each one in course is appealable, and the one that was removed is not', () => {
		const enabled = { ...settings, appealsWarnings: true };
		const cases = [
			entry(1, TypeVariation.Warning),
			entry(2, TypeVariation.Warning, 'completed'),
			entry(3, TypeVariation.Warning, 'undo'),
			entry(4, TypeVariation.Warning),
			entry(5, TypeVariation.Ban)
		];

		expect(findAppealableCases(cases, 'u', enabled).map((item) => item.id)).toEqual([5, 4, 1]);
	});

	test('GIVEN a lot of warnings THEN only the latest ones are listed', () => {
		const enabled = { ...settings, appealsWarnings: true };
		const cases = Array.from({ length: 40 }, (_, index) => entry(index + 1, TypeVariation.Warning));

		const listed = findAppealableCases(cases, 'u', enabled);

		expect(listed).toHaveLength(MaximumAppealableWarnings);
		expect(listed.map((item) => item.id)[0]).toBe(40);
	});

	test('GIVEN warnings that were appealed THEN they do not take the places of the ones that were not', () => {
		const enabled = { ...settings, appealsWarnings: true };
		const cases = Array.from({ length: 11 }, (_, index) => entry(index + 1, TypeVariation.Warning));
		const appealed = new Set(Array.from({ length: 10 }, (_, index) => index + 2));

		expect(findAppealableCases(cases, 'u', enabled, appealed).map((item) => item.id)).toContain(1);
	});

	test('GIVEN a case of another member THEN it is not theirs to appeal', () => {
		expect(findAppealableCases([entry(1, TypeVariation.Ban, 'open', 'other')], 'u', settings)).toEqual([]);
	});

	test('GIVEN an action THEN its custom ID is read back', () => {
		const id = encodeAppealId({ appealId: '12', verb: 'deny', submit: true });

		expect(id.startsWith('appeal.')).toBe(true);
		expect(decodeAppealId(id.split('.').slice(1))).toEqual({ appealId: '12', verb: 'deny', submit: true });
		expect(decodeAppealId(['12', 'explode:0'])).toBeNull();
		expect(decodeAppealId(['x', 'accept:0'])).toBeNull();
	});

	test.each([
		['42', 42],
		['#42', 42],
		[' 42 ', 42],
		['2147483647', 2147483647]
	])('GIVEN the option %j THEN it is the case %i', (value, expected) => {
		expect(parseAppealCase(value)).toBe(expected);
	});

	// A number past an `int4` would make the database refuse the query instead of finding nothing:
	test.each(['', '0', '-1', '1.5', 'nope', '##1', '2147483648', '99999999999'])('GIVEN the option %j THEN it cannot be a case', (value) => {
		expect(parseAppealCase(value)).toBeNull();
	});

	test('GIVEN a guild THEN its appeal page is on the website', () => {
		expect(getAppealUrl('254360814063058944')).toBe('https://wolfstar.rocks/app/appeal/254360814063058944');
	});
});
