import { formatGuildTimestamp } from '#utils/functions/timestamps';

describe('formatGuildTimestamp', () => {
	const date = new Date('2026-12-01T20:34:00.000Z');
	const seconds = 1_796_157_240;

	test('GIVEN no format THEN it is the short date and time', () => {
		expect(formatGuildTimestamp(date)).toBe(`<t:${seconds}:f>`);
		expect(formatGuildTimestamp(seconds)).toBe(`<t:${seconds}:f>`);
	});

	test.each([
		['ShortTime', 't'],
		['LongTime', 'T'],
		['ShortDate', 'd'],
		['LongDate', 'D'],
		['ShortDateTime', 'f'],
		['LongDateTime', 'F']
	])('GIVEN the format %s THEN the style of the timestamp is %s', (format, style) => {
		expect(formatGuildTimestamp(date, format)).toBe(`<t:${seconds}:${style}>`);
		expect(formatGuildTimestamp(seconds, format)).toBe(`<t:${seconds}:${style}>`);
	});

	test('GIVEN something that is not a format THEN it is the default one, a relative time is never written', () => {
		expect(formatGuildTimestamp(date, 'RelativeTime')).toBe(`<t:${seconds}:f>`);
		expect(formatGuildTimestamp(date, '')).toBe(`<t:${seconds}:f>`);
	});
});
