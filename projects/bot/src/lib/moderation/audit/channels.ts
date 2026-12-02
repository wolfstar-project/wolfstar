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
	/** Whether the log found a change of the channel itself (name, category, topic, position...). */
	propertiesChanged: boolean;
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
	if (changes.thread) return [{ action: AuditLogEvent.ThreadUpdate, targetId: channelId }];

	const actions: AuditLogEvent[] = [];
	if (changes.propertiesChanged) actions.push(AuditLogEvent.ChannelUpdate);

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

	if (created) actions.push(AuditLogEvent.ChannelOverwriteCreate);
	if (updated) actions.push(AuditLogEvent.ChannelOverwriteUpdate);
	if (deleted) actions.push(AuditLogEvent.ChannelOverwriteDelete);
	return actions.map((action) => ({ action, targetId: channelId }));
}

function isEmpty(overwrite: OverwriteBits): boolean {
	return overwrite.allow === 0n && overwrite.deny === 0n;
}
