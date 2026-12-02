import type { AuditKey } from '#lib/moderation/audit/targets';
import type { AuditLogEvent, Snowflake } from 'discord-api-types/v10';

/**
 * What a log compares of a thing, and how the entries of the audit log name it: the property, the field of the
 * entries, and optionally how to read the value first (a cleared text may be `null` or empty, which is no change).
 */
export type AuditFieldMap<T> = readonly (readonly [property: keyof T, field: string, normalize?: (value: never) => unknown])[];

/**
 * The fields, named as the entries of the audit log name them, of the properties that differ between two states.
 */
export function getChangedFields<T>(previous: T, next: T, map: AuditFieldMap<T>): string[] {
	const read = (value: unknown, normalize?: (value: never) => unknown) => (normalize ? normalize(value as never) : value);
	return map.filter(([property, , normalize]) => read(previous[property], normalize) !== read(next[property], normalize)).map(([, field]) => field);
}

/**
 * The entry a log of an update waits for: the update of the thing, taken only when it changed one of the fields the log
 * found changed, and none at all when the log found no field a member can change (a boost tier, an availability).
 */
export function getUpdateAuditKeys(action: AuditLogEvent, targetId: Snowflake, fields: readonly string[]): AuditKey[] {
	return fields.length === 0 ? [] : [{ action, targetId, fields }];
}
