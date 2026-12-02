import { getChangedValues, getUpdateAuditKeys, hashAuditValue } from '#lib/moderation/audit/fields';
import { AuditLogEvent } from 'discord-api-types/v10';

describe('getChangedValues of a map', () => {
	const map = [
		['name', 'name'],
		['description', 'description', (value: unknown) => (value === '' ? null : value)]
	] as const;

	test('GIVEN a rename THEN its field is named as the audit log names it', () => {
		expect(Object.keys(getChangedValues({ name: 'a', description: null }, { name: 'b', description: null }, map))).toEqual(['name']);
	});

	test('GIVEN a value that only moves between two ways of saying nothing THEN it did not change', () => {
		expect(getChangedValues({ name: 'a', description: '' }, { name: 'a', description: null }, map)).toEqual({});
	});
});

describe('getUpdateAuditKeys', () => {
	test('GIVEN no field a member can change THEN nothing is awaited', () => {
		expect(getUpdateAuditKeys(AuditLogEvent.GuildUpdate, '1', {})).toEqual([]);
	});
});

describe('hashAuditValue', () => {
	test('GIVEN the same value as the audit log and the bot read it THEN the hashes are the same', () => {
		expect(hashAuditValue(['2', '1'])).toBe(hashAuditValue(['1', '2']));
		expect(hashAuditValue([])).toBe(hashAuditValue(undefined));
		expect(hashAuditValue('')).toBe(hashAuditValue(null));
		expect(hashAuditValue(undefined)).toBe(hashAuditValue(null));
		expect(hashAuditValue(5n)).toBe(hashAuditValue(5));
	});

	test('GIVEN roles as the audit log may hold them, objects with their ID THEN they hash as the list of their IDs', () => {
		expect(
			hashAuditValue([
				{ id: '2', name: 'b' },
				{ id: '1', name: 'a' }
			])
		).toBe(hashAuditValue(['1', '2']));
	});

	test('GIVEN two different values THEN the hashes differ', () => {
		expect(hashAuditValue('a')).not.toBe(hashAuditValue('b'));
	});

	test('GIVEN the text null THEN it is not nothing', () => {
		expect(hashAuditValue('null')).not.toBe(hashAuditValue(null));
		expect(getChangedValues({ topic: null }, { topic: 'null' }, [['topic', 'topic']])).toEqual({ topic: hashAuditValue('null') });
	});

	test('GIVEN two texts with the same words in another order THEN the hashes differ, a text is not a list', () => {
		expect(hashAuditValue('alpha,beta')).not.toBe(hashAuditValue('beta,alpha'));
	});
});

describe('getChangedValues', () => {
	test('GIVEN a rename THEN the field is keyed to the hash of the new name', () => {
		expect(getChangedValues({ name: 'a' }, { name: 'b' }, [['name', 'name']])).toEqual({ name: hashAuditValue('b') });
	});

	test('GIVEN the roles of an emoji cleared THEN the value is the one of an entry that cleared them', () => {
		const map = [['roleIds', 'roles']] as const;
		expect(getChangedValues({ roleIds: ['1'] }, { roleIds: [] as string[] }, map)).toEqual({ roles: hashAuditValue([]) });
	});

	test('GIVEN the same roles in another order THEN nothing changed', () => {
		const map = [['roleIds', 'roles']] as const;
		expect(getChangedValues({ roleIds: ['1', '2'] }, { roleIds: ['2', '1'] }, map)).toEqual({});
	});

	test('GIVEN keys of values THEN they carry the fields and the values', () => {
		expect(getUpdateAuditKeys(AuditLogEvent.StickerUpdate, '3', { name: 'h' })).toEqual([
			{ action: AuditLogEvent.StickerUpdate, targetId: '3', fields: ['name'], values: { name: 'h' } }
		]);
	});
});
