import { AuditLogEvent, type APIAuditLogOptions } from 'discord-api-types/v10';
import type { AntiNukeCategory } from 'wolfstar-database';

/**
 * The audit log actions each category counts. A role update only counts when it changes the permissions of the role,
 * and an update of the server only when it changes what a nuke goes after, see {@linkcode getAntiNukeCategory}.
 */
export const AntiNukeCategoryActions: Readonly<Record<AntiNukeCategory, readonly AuditLogEvent[]>> = {
	Channels: [
		AuditLogEvent.ChannelCreate,
		AuditLogEvent.ChannelUpdate,
		AuditLogEvent.ChannelDelete,
		AuditLogEvent.ChannelOverwriteCreate,
		AuditLogEvent.ChannelOverwriteUpdate,
		AuditLogEvent.ChannelOverwriteDelete
	],
	Roles: [AuditLogEvent.RoleCreate, AuditLogEvent.RoleUpdate, AuditLogEvent.RoleDelete],
	Members: [AuditLogEvent.MemberKick, AuditLogEvent.MemberPrune, AuditLogEvent.MemberBanAdd],
	Webhooks: [AuditLogEvent.WebhookCreate, AuditLogEvent.WebhookUpdate, AuditLogEvent.WebhookDelete],
	Expressions: [AuditLogEvent.EmojiDelete, AuditLogEvent.StickerDelete, AuditLogEvent.SoundboardSoundDelete],
	Bots: [AuditLogEvent.BotAdd],
	Server: [AuditLogEvent.GuildUpdate]
};

/**
 * The fields of the server whose change is counted: what a nuke renames, defaces or opens up.
 */
const ServerKeys = new Set(['name', 'icon', 'banner', 'splash', 'vanity_url_code', 'verification_level', 'mfa_level', 'explicit_content_filter']);

const ActionCategories = new Map<AuditLogEvent, AntiNukeCategory>(
	Object.entries(AntiNukeCategoryActions).flatMap(([category, actions]) => actions.map((action) => [action, category as AntiNukeCategory]))
);

/**
 * What the Anti-Nuke needs of an audit log entry to count it.
 */
export interface AntiNukeAuditEntry {
	readonly action: AuditLogEvent;
	readonly changes: readonly { readonly key: string }[];
	readonly extra: Pick<APIAuditLogOptions, 'members_removed'> | null;
}

/**
 * The category an audit log entry counts in, `null` when the Anti-Nuke does not count it.
 *
 * @param entry - The entry.
 */
export function getAntiNukeCategory(entry: AntiNukeAuditEntry): AntiNukeCategory | null {
	const category = ActionCategories.get(entry.action) ?? null;
	switch (entry.action) {
		// Renaming or recolouring a role is not what a nuke does, giving it permissions is:
		case AuditLogEvent.RoleUpdate:
			return entry.changes.some((change) => change.key === 'permissions') ? category : null;
		case AuditLogEvent.GuildUpdate:
			return entry.changes.some((change) => ServerKeys.has(change.key)) ? category : null;
		default:
			return category;
	}
}

/**
 * How many actions an entry stands for: a prune removes many members at once and counts as each of them, every other
 * entry counts as one.
 *
 * @param entry - The entry.
 */
export function getAntiNukeWeight(entry: AntiNukeAuditEntry): number {
	if (entry.action !== AuditLogEvent.MemberPrune) return 1;

	const removed = Number(entry.extra?.members_removed ?? 0);
	return Number.isSafeInteger(removed) && removed > 0 ? removed : 1;
}
