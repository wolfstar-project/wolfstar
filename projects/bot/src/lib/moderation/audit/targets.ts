import type { GuildAuditLogsEntry } from '@wolfstar/plugin-gateway';
import { AuditLogEvent, type Snowflake } from 'discord-api-types/v10';

/**
 * What an audit log entry is remembered under: its action and the ID of what it was done to, the one the log of the
 * event knows.
 */
export interface AuditKey {
	readonly action: AuditLogEvent;
	readonly targetId: Snowflake;
	/**
	 * When a log waits: the fields, as the audit log names them, that the log found changed. An entry is taken only when
	 * it changed one of them, so the entry of another change of the same thing (a field the log does not show) is not.
	 */
	readonly fields?: readonly string[];
	/**
	 * When a log waits: the hash of the new value of each field it found changed (`hashAuditValue`). An entry that
	 * changed one of these fields to another value is of another change, and is not taken.
	 */
	readonly values?: Readonly<Record<string, string>>;
	/**
	 * When a log waits: the keys of a group are alternatives of one event (the webhooks of a channel changed, by a
	 * creation, an update or a deletion), so one entry of the group is taken for it. Keys with no group are parts of one
	 * change (a channel and its overwrites), and one entry of each is taken.
	 */
	readonly group?: string;
}

/**
 * The actions whose executor a log waits for to say who did it (the `Changed by` line). The ones the logger managers
 * handle (bans, kicks, nicknames, timeouts, role updates, bulk deletions) are not here.
 */
export const ChangedByAuditActions: ReadonlySet<AuditLogEvent> = new Set([
	AuditLogEvent.ChannelCreate,
	AuditLogEvent.ChannelUpdate,
	AuditLogEvent.ChannelDelete,
	AuditLogEvent.ChannelOverwriteCreate,
	AuditLogEvent.ChannelOverwriteUpdate,
	AuditLogEvent.ChannelOverwriteDelete,
	AuditLogEvent.RoleCreate,
	AuditLogEvent.RoleDelete,
	AuditLogEvent.EmojiCreate,
	AuditLogEvent.EmojiUpdate,
	AuditLogEvent.EmojiDelete,
	AuditLogEvent.StickerCreate,
	AuditLogEvent.StickerUpdate,
	AuditLogEvent.StickerDelete,
	AuditLogEvent.SoundboardSoundCreate,
	AuditLogEvent.SoundboardSoundUpdate,
	AuditLogEvent.SoundboardSoundDelete,
	AuditLogEvent.WebhookCreate,
	AuditLogEvent.WebhookUpdate,
	AuditLogEvent.WebhookDelete,
	AuditLogEvent.InviteDelete,
	AuditLogEvent.ThreadUpdate,
	AuditLogEvent.ThreadDelete,
	AuditLogEvent.BotAdd,
	AuditLogEvent.IntegrationCreate,
	AuditLogEvent.IntegrationDelete,
	AuditLogEvent.GuildUpdate
]);

const WebhookActions: ReadonlySet<AuditLogEvent> = new Set([AuditLogEvent.WebhookCreate, AuditLogEvent.WebhookUpdate, AuditLogEvent.WebhookDelete]);
const InviteActions: ReadonlySet<AuditLogEvent> = new Set([AuditLogEvent.InviteCreate, AuditLogEvent.InviteUpdate, AuditLogEvent.InviteDelete]);

/**
 * The keys an audit log entry is remembered under, none for an action no log waits for.
 *
 * @remarks Discord only says which channel the webhooks of changed, so a webhook entry is keyed by the channel of its
 * changes; an invite has no ID, so its entry is keyed by its code.
 */
export function getAuditKeys(entry: Pick<GuildAuditLogsEntry, 'action' | 'targetId' | 'changes'>): AuditKey[] {
	if (!ChangedByAuditActions.has(entry.action)) return [];

	const targetId = WebhookActions.has(entry.action)
		? readChange(entry.changes, 'channel_id')
		: InviteActions.has(entry.action)
			? readChange(entry.changes, 'code')
			: entry.targetId;
	return targetId ? [{ action: entry.action, targetId }] : [];
}

function readChange(changes: GuildAuditLogsEntry['changes'], key: string): string | null {
	const change = changes.find((entry) => entry.key === key);
	const value = change?.new ?? change?.old;
	return typeof value === 'string' ? value : null;
}
