import type { AuditKey } from '#lib/moderation/audit/targets';
import type { AuditLogEvent, Snowflake } from 'discord-api-types/v10';
import { createHash } from 'node:crypto';

/**
 * What a log compares of a thing, and how the entries of the audit log name it: the property, the field of the
 * entries, and optionally how to read the value first (a cleared text may be `null` or empty, which is no change).
 */
export type AuditFieldMap<T> = readonly (readonly [property: keyof T, field: string, normalize?: (value: never) => unknown])[];

/**
 * The fields, named as the entries of the audit log name them, of the properties that differ between two states.
 */
export function getChangedFields<T>(previous: T, next: T, map: AuditFieldMap<T>): string[] {
	return Object.keys(getChangedValues(previous, next, map));
}

/**
 * A value of a field as the audit log and the bot both read it: nothing (`null`, missing, empty, an empty list), a list
 * whatever its order (the roles of an emoji), or the text of anything else, as it is.
 */
function normalizeAuditValue(value: unknown): string {
	// Each kind of value has its own prefix, so the text `null` is never nothing and a text is never a list:
	if (value === null || value === undefined || value === '') return 'n:';
	// A list is the same whatever its order, and an empty one is nothing; a text is kept as it is, commas included:
	if (Array.isArray(value)) return value.length === 0 ? 'n:' : `l:${JSON.stringify(value.map(String).sort())}`;
	if (typeof value === 'string') return `s:${value}`;
	if (typeof value === 'object') return `o:${JSON.stringify(value)}`;
	return `v:${String(value)}`;
}

/**
 * A short hash of a value, see {@linkcode normalizeAuditValue}, which is what an entry keeps of the new value of a field:
 * a log compares it with the value it sees, so the entry of another change of the same field is not taken for its own.
 */
export function hashAuditValue(value: unknown): string {
	return hashOf(normalizeAuditValue(value));
}

function hashOf(normalized: string): string {
	return createHash('sha1').update(normalized).digest('hex').slice(0, 12);
}

/**
 * The fields of the properties that differ between two states, each with the hash of its new value.
 */
export function getChangedValues<T>(previous: T, next: T, map: AuditFieldMap<T>): Record<string, string> {
	const read = (value: unknown, normalize?: (value: never) => unknown) => (normalize ? normalize(value as never) : value);
	const changed: Record<string, string> = {};
	for (const [property, field, normalize] of map) {
		const value = normalizeAuditValue(read(next[property], normalize));
		if (normalizeAuditValue(read(previous[property], normalize)) !== value) changed[field] = hashOf(value);
	}

	return changed;
}

/**
 * The entry a log of an update waits for: the update of the thing, taken only when it changed one of the fields the log
 * found changed, to the value the log sees, and none at all when the log found no field a member can change (a boost
 * tier, an availability).
 *
 * @param changed - The fields the log found changed, or the hashes of their new values by field, see
 * {@linkcode getChangedValues}.
 */
export function getUpdateAuditKeys(
	action: AuditLogEvent,
	targetId: Snowflake,
	changed: readonly string[] | Readonly<Record<string, string>>
): AuditKey[] {
	if (Array.isArray(changed)) return changed.length === 0 ? [] : [{ action, targetId, fields: changed }];

	const values = changed as Readonly<Record<string, string>>;
	const fields = Object.keys(values);
	return fields.length === 0 ? [] : [{ action, targetId, fields, values }];
}
