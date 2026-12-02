import { ComponentType, MessageFlags, type APIContainerComponent } from 'discord-api-types/v10';
import type { StatusMessage } from '#utils/status';
import { readSettings } from '#lib/database';
import { escapeMarkdown } from 'wolfstar-shared';

const Backslash = String.fromCharCode(92);

/**
 * Escapes a name a member or an administrator chose, so it shows as typed in a message of the bot.
 *
 * @remarks `escapeMarkdown` leaves the syntax of masked links (`[text](url)`) and of mentions and timestamps (`<@id>`,
 * `<t:…>`) alone, and a heading renders them all: a nickname such as `[Free Nitro](https://…)` would be a link the bot
 * itself posts. Their opening characters are escaped, which is enough to make each one plain text. The `://` of a link
 * typed in a name is escaped too, so `https://…` is not made clickable. A bare domain (`example.com`) is still linked by
 * Discord, which no escape prevents without changing the name.
 */
export function escapeWhoisText(text: string): string {
	// A backslash the name already has is escaped first, or it would turn the one added in front of a character into a
	// literal backslash and leave the character free: `<@id>` after a backslash of its own would be a mention again.
	const own = text.replaceAll(Backslash, Backslash + Backslash);
	const escaped = [...escapeMarkdown(own)].map((char) => ('<[]'.includes(char) ? Backslash + char : char)).join('');
	// Discord links `https://…` in plain text, and a name can hold one. An escaped colon is no longer the start of a link.
	return escaped.replaceAll('://', `${Backslash}://`);
}

export interface WhoisMedia {
	url: string;
	description: string;
}
export interface WhoisList {
	title: string;
	entries: readonly string[];
	more: (count: number) => string;
	empty?: string;
	maxEntries?: number;
	separator?: string;
}
export type WhoisSection = { kind: 'text'; title?: string; text: string } | ({ kind: 'list' } & WhoisList);
/**
 * What a server chose for the profiles: how their dates are written, and whether only who asked sees them.
 */
export interface WhoisPreferences {
	/**
	 * The `time-format` of the server.
	 */
	timeFormat: string;
	/**
	 * Whether only who asked sees the profile, the `ephemeral-responses` of the server.
	 */
	ephemeral: boolean;
}

/**
 * Reads what the server chose for the profiles.
 *
 * @param guildId - The ID of the server.
 */
export async function readWhoisPreferences(guildId: string): Promise<WhoisPreferences> {
	const settings = await readSettings(guildId);
	return { timeFormat: settings.timeFormat, ephemeral: settings.ephemeralResponses };
}

export interface WhoisIdentity {
	title: string;
	subtitle?: string;
	footer: string;
	accentColor?: number;
	hero?: WhoisMedia;
	thumbnail?: WhoisMedia;
	media?: readonly WhoisMedia[];
	/**
	 * Whether only who asked sees the profile.
	 */
	ephemeral?: boolean;
}
export interface WhoisProfile extends WhoisIdentity {
	sections: readonly WhoisSection[];
}

/** Preserve complete mentions, timestamps, links and words when a translated block exceeds its budget. */
function fitText(text: string, budget: number): string {
	if (text.length <= budget) return text;
	let result = '';
	for (const token of text.match(/<[^>]+>|\[[^\]]*\]\([^)]*\)|\S+|\s+/g) ?? []) {
		if (result.length + token.length > budget - 1) break;
		result += token;
	}
	return `${result.trimEnd()}…`;
}

function listText(list: WhoisList, budget: number): string {
	if (!list.entries.length) return fitText(list.empty ?? '', budget);
	let count = Math.min(list.entries.length, list.maxEntries ?? list.entries.length);
	while (count >= 0) {
		const omitted = list.entries.length - count;
		const suffix = omitted ? fitText(list.more(omitted), Math.min(300, budget)) : '';
		const entries = list.entries.slice(0, count).join(list.separator ?? ' ');
		const text = [entries, suffix].filter(Boolean).join('\n');
		if (text.length <= budget) return text;
		count--;
	}
	return '';
}

/** One bounded, non-interactive profile. All inputs are resolved and translated by the caller. */
export function renderWhoisProfile(data: WhoisProfile): StatusMessage {
	const components: APIContainerComponent['components'] = [];
	const gallery = (media: readonly WhoisMedia[]) => ({
		type: ComponentType.MediaGallery as const,
		items: media.slice(0, 10).map((item) => ({ media: { url: item.url }, description: fitText(item.description, 1024) }))
	});
	if (data.hero) components.push(gallery([data.hero]));
	const heading = `### ${fitText(data.title, 250)}${data.subtitle ? `\n${fitText(data.subtitle, 450)}` : ''}`;
	const header = { type: ComponentType.TextDisplay as const, content: heading };
	if (data.thumbnail)
		components.push({
			type: ComponentType.Section,
			components: [header],
			accessory: { type: ComponentType.Thumbnail, media: { url: data.thumbnail.url }, description: fitText(data.thumbnail.description, 1024) }
		});
	else components.push(header);

	const footer = `-# ${fitText(data.footer, 450)}`;
	let remaining = 4000 - heading.length - footer.length;
	const sections = data.sections
		.filter((section) => (section.kind === 'list' ? section.entries.length || section.empty : section.text))
		.slice(0, 10);
	for (const [index, section] of sections.entries()) {
		const title = section.title ? `**${fitText(section.title, 100)}**\n` : '';
		// Reserve a useful share for every later group instead of letting one long topic consume all roles/permissions.
		const budget = Math.min(1800, Math.floor(remaining / (sections.length - index)));
		const room = Math.max(0, budget - title.length);
		const body = section.kind === 'list' ? listText(section, room) : fitText(section.text, room);
		if (!body) continue;
		const content = title + body;
		components.push({ type: ComponentType.Separator, divider: true, spacing: 1 }, { type: ComponentType.TextDisplay, content });
		remaining -= content.length;
	}
	if (data.media?.length) components.push(gallery(data.media));
	components.push({ type: ComponentType.TextDisplay, content: footer });
	return {
		components: [{ type: ComponentType.Container, ...(data.accentColor ? { accent_color: data.accentColor } : {}), components }],
		flags: MessageFlags.IsComponentsV2 | (data.ephemeral ? MessageFlags.Ephemeral : 0),
		allowed_mentions: { parse: [] }
	};
}
