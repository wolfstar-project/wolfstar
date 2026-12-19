import type { Translator } from '#lib/structures/commands/utils';
import { getEmojiComponent } from '#utils/emojis';
import type { EmojiKey } from '#utils/emojis';
import { messageLink } from '@discordjs/formatters';
import type { EmbedBuilder } from '@discordjs/builders';
import { minutes } from 'wolfstar-shared';
import { decodeCustomIdContent, encodeCustomId } from '@wolfstar/http-framework-utilities';
import { ComponentType, MenuActionItemStyle } from 'discord-api-types/v10';
import type {
	APIActionRowComponent,
	APIMenuActionItemComponent,
	APIMessageTopLevelComponent,
	APIOverflowMenuComponent,
	APITextDisplayComponent,
	Snowflake
} from 'discord-api-types/v10';

/**
 * The name of the interaction handler of the overflow menu under the log of an auto-moderation rule, which is also the
 * first part of the custom ID of its items.
 */
export const AutomodReviewHandlerName = 'automodReview';

/**
 * What a moderator can do from the log of a rule: the item that jumps to the message has no verb, it is a link.
 *
 * - `spam` deletes what the member sent in the last hour and times them out. Discord gives bots no way to report a
 *   message to its Trust & Safety, so it acts in the server only.
 * - `dismiss` closes the log: the message stays, the menu goes and the log says who closed it.
 */
export const AutomodReviewVerbs = ['delete', 'spam', 'dismiss', 'timeout', 'kick', 'ban'] as const;
export type AutomodReviewVerb = (typeof AutomodReviewVerbs)[number];

/**
 * The commands each item stands for, which a server may have disabled, restricted or turned the module of off: the
 * `commandsEnabled` precondition asks about each before the item is handled. Marking as spam deletes and times out,
 * so it stands for both commands. Closing a log acts on nobody, so it stands for none.
 */
export const AutomodReviewCommands = {
	delete: ['prune'],
	spam: ['prune', 'mute'],
	dismiss: [],
	timeout: ['mute'],
	kick: ['kick'],
	ban: ['ban']
} as const satisfies Record<AutomodReviewVerb, ReadonlyArray<string>>;

/**
 * The commands the item with a custom ID stands for.
 *
 * @param customId - The whole custom ID of the item.
 * @returns The names of the commands, empty when the item stands for none or it is not the custom ID of an item of the menu.
 */
export function getAutomodReviewCommands(customId: string): ReadonlyArray<string> {
	const decoded = decodeAutomodReviewId(customId.split('.').slice(1));
	return decoded === null ? [] : AutomodReviewCommands[decoded.verb];
}

/**
 * How long the member is timed out for by the `timeout` item, in milliseconds.
 */
const TimeoutMinutes = 10;
export const AutomodReviewTimeoutDuration = minutes(TimeoutMinutes);

/**
 * How far back the `spam` item deletes what the member sent, in milliseconds.
 */
export const AutomodReviewSpamWindow = minutes(60);

/**
 * What a log of a rule points to: the member who sent the message, and the message.
 */
export interface AutomodReviewTarget {
	guildId: Snowflake;
	channelId: Snowflake;
	messageId: Snowflake;
	/**
	 * Who sent the message.
	 */
	userId: Snowflake;
}

/**
 * Builds the custom ID of an item of the menu, `automodReview.<userId>.<verb>:<channelId>:<messageId>`.
 *
 * @remarks Everything the handler needs is in the custom ID, so the items keep working after a restart and on any
 * process. The guild is the one of the interaction.
 */
export function encodeAutomodReviewId(target: Omit<AutomodReviewTarget, 'guildId'>, verb: AutomodReviewVerb): string {
	return encodeCustomId(AutomodReviewHandlerName, target.userId, `${verb}:${target.channelId}:${target.messageId}`);
}

/**
 * Reads what {@linkcode encodeAutomodReviewId} wrote from the content the framework parsed out of a custom ID.
 *
 * @returns The verb and where it points to, `null` when the custom ID is not one of the menu.
 */
export function decodeAutomodReviewId(content: unknown): (Omit<AutomodReviewTarget, 'guildId'> & { verb: AutomodReviewVerb }) | null {
	const decoded = decodeCustomIdContent(content);
	if (decoded === null) {
		return null;
	}

	const [verb, channelId, messageId, ...rest] = decoded.action.split(':');
	if (rest.length > 0 || !isAutomodReviewVerb(verb)) {
		return null;
	}
	if (!isSnowflake(decoded.sessionId) || !isSnowflake(channelId) || !isSnowflake(messageId)) {
		return null;
	}
	return { verb, userId: decoded.sessionId, channelId, messageId };
}

function isAutomodReviewVerb(value: string | undefined): value is AutomodReviewVerb {
	return (AutomodReviewVerbs as ReadonlyArray<string | undefined>).includes(value);
}

function isSnowflake(value: string | undefined): value is Snowflake {
	return value !== undefined && /^\d{17,20}$/.test(value);
}

/**
 * The menu under the log of a rule, in the groups of Discord's own moderation menu: the message, the member, and the
 * link to where the message was.
 *
 * @param t - The function to translate with, in the language of the guild.
 * @param target - What the log points to.
 */
export function getAutomodReviewMenu(t: Translator, target: AutomodReviewTarget): APIOverflowMenuComponent {
	const item = (
		verb: AutomodReviewVerb,
		style: MenuActionItemStyle,
		label: string,
		description: string,
		emoji: EmojiKey
	): APIMenuActionItemComponent => ({
		type: ComponentType.MenuActionItem,
		style: style as MenuActionItemStyle.Default | MenuActionItemStyle.Danger,
		custom_id: encodeAutomodReviewId(target, verb),
		label,
		description,
		emoji: getEmojiComponent(emoji)
	});

	return {
		type: ComponentType.OverflowMenu,
		groups: [
			{
				label: t('events/moderation:reviewGroupMessage'),
				components: [
					item(
						'delete',
						MenuActionItemStyle.Danger,
						t('events/moderation:reviewDeleteLabel'),
						t('events/moderation:reviewDeleteDescription'),
						'Remove'
					),
					item(
						'spam',
						MenuActionItemStyle.Danger,
						t('events/moderation:reviewSpamLabel'),
						t('events/moderation:reviewSpamDescription'),
						'SpammerIcon'
					),
					item(
						'dismiss',
						MenuActionItemStyle.Default,
						t('events/moderation:reviewDismissLabel'),
						t('events/moderation:reviewDismissDescription'),
						'Checked'
					)
				]
			},
			{
				label: t('events/moderation:reviewGroupMember'),
				components: [
					item(
						'timeout',
						MenuActionItemStyle.Default,
						t('events/moderation:reviewTimeoutLabel', { minutes: TimeoutMinutes }),
						t('events/moderation:reviewTimeoutDescription'),
						'Mute'
					),
					item(
						'kick',
						MenuActionItemStyle.Danger,
						t('events/moderation:reviewKickLabel'),
						t('events/moderation:reviewKickDescription'),
						'Kick'
					),
					item('ban', MenuActionItemStyle.Danger, t('events/moderation:reviewBanLabel'), t('events/moderation:reviewBanDescription'), 'Ban')
				]
			},
			{
				label: t('events/moderation:reviewGroupContext'),
				components: [
					{
						type: ComponentType.MenuActionItem,
						style: MenuActionItemStyle.Link,
						url: messageLink(target.channelId, target.messageId, target.guildId),
						label: t('events/moderation:reviewJumpLabel')
					}
				]
			}
		]
	};
}

/**
 * What a log of a rule is: an embed, or a message made of components that is not sent yet.
 */
interface ComponentsLogMessage {
	components: Array<APIMessageTopLevelComponent>;
}

/**
 * Puts the review menu in its own row under a log made of components, which is the only kind of message that takes it
 * (an embed cannot be sent with them, see {@linkcode embedToLogOptions}).
 *
 * @remarks The row is under the container instead of inside it: Discord counts the text of every component of a
 * container against the 4000 characters a log holds, and the row has none.
 */
export function withAutomodReviewMenu<Message extends ComponentsLogMessage>(message: Message, menu: APIOverflowMenuComponent): Message {
	const row: APIActionRowComponent<APIOverflowMenuComponent> = { type: ComponentType.ActionRow, components: [menu] };
	return { ...message, components: [...message.components, row] };
}

/**
 * Tells the embed a rule logs from the message of components it logs instead: only the second has `components`.
 *
 * @param log - What the rule logged.
 */
export function isEmbedLog<Log extends ComponentsLogMessage>(log: EmbedBuilder | Log): log is EmbedBuilder {
	return !('components' in log);
}

/**
 * Reads the parts of an embed a log of a rule has, to write them as a message of components: the colour, the text, the
 * line at the bottom and the time.
 *
 * @remarks The embeds of the rules only have a description and a footer, so a title or a field would be dropped.
 */
export function embedToLogOptions(embed: EmbedBuilder) {
	const data = embed.toJSON();
	return {
		color: data.color ?? 0,
		content: data.description ?? '',
		footer: data.footer?.text ?? '',
		timestamp: data.timestamp === undefined ? undefined : new Date(data.timestamp)
	};
}

/**
 * Takes the review menu off a message that has it, which is the log Discord is asked for again when it refuses the menu.
 *
 * @param message - The message to send.
 * @returns The message without its menu, `null` when it has none.
 */
export function withoutAutomodReviewMenu<Message extends { components?: ReadonlyArray<unknown> | null | undefined }>(
	message: Message
): Message | null {
	const { components } = message;
	if (components === undefined || components === null) {
		return null;
	}

	const rest = components.filter((component) => !isReviewMenuRow(component));
	return rest.length === components.length ? null : { ...message, components: rest };
}

function isReviewMenuRow(component: unknown): boolean {
	if (typeof component !== 'object' || component === null || !('type' in component) || component.type !== ComponentType.ActionRow) {
		return false;
	}
	const { components } = component as { components?: Array<{ type?: unknown }> };
	return components?.some((inner) => inner.type === ComponentType.OverflowMenu) ?? false;
}

/**
 * Closes the log of a rule: the menu goes, so nobody acts on it any more, and a line under it says who closed it.
 *
 * @param components - The components of the log as Discord sent them.
 * @param note - The line that says who closed it, which pings nobody: the log is edited with no allowed mentions.
 * @returns The components of the log, `null` when it has no menu, which is a log that is already closed.
 */
export function dismissAutomodReviewLog<Component extends { type: ComponentType }>(
	components: ReadonlyArray<Component>,
	note: string
): Array<Component | APITextDisplayComponent> | null {
	const rest = withoutAutomodReviewMenu({ components });
	if (rest === null) {
		return null;
	}
	return [...rest.components, { type: ComponentType.TextDisplay, content: `-# ${note}` }];
}
