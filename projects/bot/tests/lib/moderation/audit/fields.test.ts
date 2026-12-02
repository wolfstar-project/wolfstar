import { getChangedFields, getUpdateAuditKeys } from '#lib/moderation/audit/fields';
import { AuditLogEvent } from 'discord-api-types/v10';

describe('getChangedFields', () => {
	const map = [
		['name', 'name'],
		['description', 'description', (value: unknown) => (value === '' ? null : value)]
	] as const;

	test('GIVEN a rename THEN its field is named as the audit log names it', () => {
		expect(getChangedFields({ name: 'a', description: null }, { name: 'b', description: null }, map)).toEqual(['name']);
	});

	test('GIVEN a value that only moves between two ways of saying nothing THEN it did not change', () => {
		expect(getChangedFields({ name: 'a', description: '' }, { name: 'a', description: null }, map)).toEqual([]);
	});
});

describe('getUpdateAuditKeys', () => {
	test('GIVEN fields THEN the entry of the update is awaited for them', () => {
		expect(getUpdateAuditKeys(AuditLogEvent.StickerUpdate, '3', ['name'])).toEqual([
			{ action: AuditLogEvent.StickerUpdate, targetId: '3', fields: ['name'] }
		]);
	});

	test('GIVEN no field a member can change THEN nothing is awaited', () => {
		expect(getUpdateAuditKeys(AuditLogEvent.GuildUpdate, '1', [])).toEqual([]);
	});
});
