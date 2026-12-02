import { Colors } from '#utils/constants';
import { createEventLogMessage } from '#utils/functions/logs';
import type { MessageCreateOptions } from '@wolfstar/plugin-gateway';
import type { APIEmbed } from 'discord-api-types/v10';

/**
 * The embed of a log as the API holds it, which an {@linkcode EmbedBuilder} gives with `toJSON()`.
 */
type LogEmbed = APIEmbed;

/**
 * Makes a text a member or an administrator chose safe to put between backticks: a backtick in it would close the code
 * span and leave the rest to be read as Markdown, a link included, and so would a line break.
 */
export function toCodeSpanText(value: string): string {
	return value.replaceAll('`', '\u02CB').replaceAll(/\r\n|[\r\n]/g, ' ');
}

/**
 * Keeps the text a member chose from rendering what an embed would show as typed: a line that starts with `### ` or `-# `
 * becomes a heading or a subtext in a text display, and `[text](url)` a link. No event log has a link of its own.
 */
export function neutralizeLogMarkdown(value: string): string {
	return value.replaceAll(/^([ \t]*)(#{1,3}(?=\s)|-#(?=\s))/gm, '$1\\$2').replaceAll('](', ']\\(');
}

/**
 * Makes the components layout of a log out of its embed, for the servers that turned `logs.components-layout` on.
 *
 * @remarks
 *
 * The logs of the events of the server are written as an embed: the name of what the log is about (and its ID) in the
 * author, the changes in the description and what happened in the footer. The components have none of them, so the
 * pieces move: what happened is the title, the author is the line under it, the description and the fields are the
 * content, and the thumbnail and the image are shown with it. The log is returned as it is when it is not one embed
 * alone, or when it carries a file (a message made of components has no `files` of its own).
 *
 * @param message - The message of the log.
 * @param timeFormat - The `time-format` of the guild.
 */
export function toComponentsLog(message: MessageCreateOptions, timeFormat: string): MessageCreateOptions {
	const embeds = message.embeds ?? [];
	const [first] = embeds;
	if (embeds.length !== 1 || first === undefined) return message;
	if (message.components !== undefined || (message.files !== undefined && message.files.length > 0)) return message;

	const embed: LogEmbed = 'toJSON' in first ? first.toJSON() : first;
	const title = embed.footer?.text ?? embed.title;
	if (title === undefined) return message;

	const content = [embed.description, ...(embed.fields ?? []).map((field) => `**${field.name}**\n${field.value}`)]
		.filter((part): part is string => part !== undefined && part !== '')
		.map((part) => neutralizeLogMarkdown(part));

	const log = createEventLogMessage({
		color: embed.color ?? Colors.Amber,
		title,
		// The name is a member's or a role's: in a code span no link or heading in it is rendered.
		details: embed.author === undefined ? '' : `\`${toCodeSpanText(embed.author.name)}\``,
		thumbnail: embed.thumbnail?.url,
		content: content.join('\n'),
		images: embed.image === undefined ? undefined : [embed.image.url],
		footer: '',
		timestamp: embed.timestamp === undefined ? undefined : new Date(embed.timestamp),
		timeFormat
	});

	const { embeds: _embeds, ...rest } = message;
	// The log is typed as a constant, whose allowed mentions are read-only:
	return { ...rest, ...log, allowed_mentions: { parse: [] } };
}
