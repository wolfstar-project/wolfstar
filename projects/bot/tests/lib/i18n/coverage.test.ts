import { measureLanguageCoverage } from '#lib/i18n/coverage';

describe('measureLanguageCoverage', () => {
	const base = {
		'commands/report': {
			title: 'Report',
			button: { claim: 'Claim', dismiss: 'Dismiss' },
			notes_one: '{{count}} note',
			notes_other: '{{count}} notes'
		},
		globals: { yes: 'Yes' }
	};

	test('GIVEN a language that translates every key THEN it covers all of the base', () => {
		expect(measureLanguageCoverage(base, base)).toBe(1);
	});

	test('GIVEN a language that translates none THEN it covers nothing', () => {
		expect(measureLanguageCoverage(base, {})).toBe(0);
	});

	test('GIVEN nested keys in several namespaces THEN each text counts once', () => {
		const target = { 'commands/report': { button: { claim: 'Reclamar' } }, globals: { yes: 'Sí' } };

		// 5 keys in the base: title, button.claim, button.dismiss, notes and yes.
		expect(measureLanguageCoverage(base, target)).toBe(2 / 5);
	});

	test('GIVEN a plural with the forms of another grammar THEN it counts as the one key it translates', () => {
		const target = { 'commands/report': { notes_one: '{{count}} nota', notes_few: '{{count}} notatki', notes_many: '{{count}} notatek' } };

		expect(measureLanguageCoverage(base, target)).toBe(1 / 5);
	});

	test('GIVEN empty texts or a key the base lacks THEN they are no translation', () => {
		const target = { 'commands/report': { title: '', button: { claim: '   ' } }, globals: { no: 'No' } };

		expect(measureLanguageCoverage(base, target)).toBe(0);
	});

	test('GIVEN the same key in another namespace THEN it is not the key of the base', () => {
		expect(measureLanguageCoverage(base, { globals: { title: 'Report' } })).toBe(0);
	});

	test('GIVEN a base with no key THEN every language covers it', () => {
		expect(measureLanguageCoverage({}, {})).toBe(1);
	});
});
