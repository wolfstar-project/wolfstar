import { CaseHashIndex, CaseHashPattern, createCaseHash, isCaseHash, isCaseHashClash } from '../../../src/settings/cases/hash.js';

describe('createCaseHash', () => {
	test('GIVEN many hashes THEN each is eight characters, a letter from a to f first, then hexadecimal', () => {
		for (let index = 0; index < 2000; index++) {
			expect(createCaseHash()).toMatch(CaseHashPattern);
		}
	});

	test('GIVEN many hashes THEN they are not all the same', () => {
		const hashes = new Set(Array.from({ length: 500 }, () => createCaseHash()));
		expect(hashes.size).toBeGreaterThan(490);
	});
});

describe('isCaseHash', () => {
	test.each(['a1b2c3d4', 'f0000000', 'A1B2C3D4'])('GIVEN %s THEN it is an ID', (value) => {
		expect(isCaseHash(value)).toBe(true);
	});

	// A number never starts with a letter, and a text that is not eight characters of hexadecimal is not an ID:
	test.each(['12', '12345678', '1abcdef0', 'a1b2c3d', 'a1b2c3d4e', 'g1b2c3d4', 'latest', ''])('GIVEN %s THEN it is not', (value) => {
		expect(isCaseHash(value)).toBe(false);
	});
});

describe('isCaseHashClash', () => {
	test('GIVEN the unique violation of the index THEN it is a clash', () => {
		expect(isCaseHashClash(Object.assign(new Error('duplicate key'), { code: '23505', constraint: CaseHashIndex }))).toBe(true);
	});

	test('GIVEN a clash wrapped by another error THEN it is a clash', () => {
		const cause = new Error(`duplicate key value violates unique constraint "${CaseHashIndex}"`);
		expect(isCaseHashClash(new Error('The write failed', { cause }))).toBe(true);
	});

	test('GIVEN another unique violation THEN it is not', () => {
		expect(
			isCaseHashClash(Object.assign(new Error('duplicate key value violates unique constraint "ModerationAction_pkey"'), { code: '23505' }))
		).toBe(false);
	});

	test.each([null, undefined, 'text', 42, new Error('boom')])('GIVEN %s THEN it is not', (error) => {
		expect(isCaseHashClash(error)).toBe(false);
	});
});
