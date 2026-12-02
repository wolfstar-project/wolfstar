import { getChangedFields, getChangedValues, getUpdateAuditKeys, type AuditFieldMap } from '#lib/moderation/audit/fields';
import type { AuditKey } from '#lib/moderation/audit/targets';
import { AuditLogEvent, type Snowflake } from 'discord-api-types/v10';

/**
 * The permissions an overwrite of a channel allows and denies.
 */
export interface OverwriteBits {
	readonly allow: bigint;
	readonly deny: bigint;
}

export interface ChannelUpdateChanges {
	/** Whether the channel is a thread, whose changes are entries of their own. */
	thread: boolean;
	/**
	 * The fields of the channel itself the log found changed, as the audit log names them, with the hash of each new
	 * value, see {@linkcode getChangedChannelValues}.
	 */
	changedValues: Readonly<Record<string, string>>;
	/** The overwrites before and after the update, by the ID of the role or member they are for. */
	previousOverwrites: ReadonlyMap<Snowflake, OverwriteBits>;
	nextOverwrites: ReadonlyMap<Snowflake, OverwriteBits>;
}

/**
 * The audit log entries that explain what the log of an updated channel found changed, and no other: an entry of the
 * overwrites is awaited only when the log shows a change of the overwrites of that kind, and the entry of the channel
 * only when it shows a change of the channel, so the entry of another change of the same channel a moment before (a
 * rename by somebody else while these permissions changed) cannot be taken for this one.
 *
 * @remarks An overwrite with nothing allowed nor denied is not shown by the log, so its creation or deletion is not
 * awaited either.
 */
export function getChannelUpdateAuditKeys(channelId: Snowflake, changes: ChannelUpdateChanges): AuditKey[] {
	if (changes.thread) {
		return getUpdateAuditKeys(AuditLogEvent.ThreadUpdate, channelId, changes.changedValues);
	}

	const keys: AuditKey[] = [];
	keys.push(...getUpdateAuditKeys(AuditLogEvent.ChannelUpdate, channelId, changes.changedValues));

	let created = false;
	let updated = false;
	let deleted = false;
	for (const [id, next] of changes.nextOverwrites) {
		const previous = changes.previousOverwrites.get(id);
		if (previous === undefined) created ||= !isEmpty(next);
		else updated ||= previous.allow !== next.allow || previous.deny !== next.deny;
	}

	for (const [id, previous] of changes.previousOverwrites) {
		if (!changes.nextOverwrites.has(id)) deleted ||= !isEmpty(previous);
	}

	if (created) keys.push({ action: AuditLogEvent.ChannelOverwriteCreate, targetId: channelId });
	if (updated) keys.push({ action: AuditLogEvent.ChannelOverwriteUpdate, targetId: channelId });
	if (deleted) keys.push({ action: AuditLogEvent.ChannelOverwriteDelete, targetId: channelId });
	return keys;
}

/**
 * What the log of an updated channel compares of it, the fields of the kind of channel it is not being `null`.
 */
export interface ChannelFieldSnapshot {
	name: string | null;
	parentId: Snowflake | null;
	type: number;
	position: number | null;
	nsfw: boolean | null;
	topic: string | null;
	rateLimitPerUser: number | null;
	bitrate: number | null;
	userLimit: number | null;
}

/**
 * The fields of a channel that differ between two states of it, named as the entries of the audit log name them.
 */
export function getChangedChannelFields(previous: ChannelFieldSnapshot, next: ChannelFieldSnapshot): string[] {
	return getChangedFields(previous, next, ChannelFields);
}

/**
 * What the log compares of a channel, named as the entries of the audit log name it.
 */
const ChannelFields: AuditFieldMap<ChannelFieldSnapshot> = [
	['name', 'name'],
	['parentId', 'parent_id'],
	['type', 'type'],
	['position', 'position'],
	['nsfw', 'nsfw'],
	['topic', 'topic'],
	['rateLimitPerUser', 'rate_limit_per_user'],
	['bitrate', 'bitrate'],
	['userLimit', 'user_limit']
];

function isEmpty(overwrite: OverwriteBits): boolean {
	return overwrite.allow === 0n && overwrite.deny === 0n;
}

/**
 * The fields of a channel that differ between two states of it, named as the entries of the audit log name them, each
 * with the hash of its new value.
 */
export function getChangedChannelValues(previous: ChannelFieldSnapshot, next: ChannelFieldSnapshot): Record<string, string> {
	return getChangedValues(previous, next, ChannelFields);
}
