import { getAntiNukeWriteDenial, isAntiNukeImmune, isAntiNukeTrusted } from '#lib/moderation/antinuke/trust';

const settings = { antiNukeImmuneUsers: ['10'], antiNukeImmuneRoles: ['20'] };

describe('isAntiNukeTrusted', () => {
	test('GIVEN the owner or an immune user THEN they are trusted, and nobody else is', () => {
		expect(isAntiNukeTrusted(settings, '1', '1')).toBe(true);
		expect(isAntiNukeTrusted(settings, '1', '10')).toBe(true);
		expect(isAntiNukeTrusted(settings, '1', '11')).toBe(false);
	});

	test('GIVEN who holds an immune role THEN they are not trusted for it', () => {
		expect(isAntiNukeTrusted(settings, '1', '20')).toBe(false);
	});
});

describe('isAntiNukeImmune', () => {
	const base = { roleIds: [] as string[], ownerId: '1', botId: '2' };

	test('GIVEN the owner, the bot, an immune user or who holds an immune role THEN their actions are not counted', () => {
		expect(isAntiNukeImmune(settings, { ...base, userId: '1' })).toBe(true);
		expect(isAntiNukeImmune(settings, { ...base, userId: '2' })).toBe(true);
		expect(isAntiNukeImmune(settings, { ...base, userId: '10' })).toBe(true);
		expect(isAntiNukeImmune(settings, { ...base, userId: '30', roleIds: ['20'] })).toBe(true);
	});

	test('GIVEN anybody else THEN their actions are counted', () => {
		expect(isAntiNukeImmune(settings, { ...base, userId: '30', roleIds: ['21'] })).toBe(false);
	});
});

describe('getAntiNukeWriteDenial', () => {
	test('GIVEN a write with no key of the Anti-Nuke THEN nobody is denied', () => {
		expect(getAntiNukeWriteDenial(['prefix'], settings, '1', '30')).toBeNull();
	});

	test('GIVEN a write of the Anti-Nuke by who is not trusted THEN it is denied', () => {
		expect(getAntiNukeWriteDenial(['antiNukeEnabled'], settings, '1', '30')).toBe('notTrusted');
	});

	test('GIVEN a write of the immune lists THEN only the owner may', () => {
		expect(getAntiNukeWriteDenial(['antiNukeImmuneUsers'], settings, '1', '10')).toBe('ownerOnly');
		expect(getAntiNukeWriteDenial(['antiNukeImmuneRoles'], settings, '1', '1')).toBeNull();
		expect(getAntiNukeWriteDenial(['antiNukeEnabled'], settings, '1', '10')).toBeNull();
	});
});
