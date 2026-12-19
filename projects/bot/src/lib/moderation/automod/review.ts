import type { Translator } from '#lib/structures/commands/utils';
import { getEmojiComponent } from '#utils/emojis';
import { MaximumLogMessageLength } from '#utils/functions/logs';
import type { EmojiKey } from '#utils/emojis';
import { messageLink } from '@discordjs/formatters';
import type { EmbedBuilder } from '@discordjs/builders';
import { minutes } from 'wolfstar-shared';
import { decodeCustomIdContent, encodeCustomId } from '@wolfstar/http-framework-utilities';
import { ComponentType, MenuActionItemStyle } from 'discord-api-types/v10';
import type {
	APIActionRowComponent,
	APIContainerComponent,
	APIMenuActionItemComponent,
	APIMessageTopLevelComponent,
	APIOverflowMenuComponent,
	APISectionComponent,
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
 * The text next to the menu in the log of a rule: what it is for, in the language of the guild.
 *
 * @param t - The function to translate with, in the language of the guild.
 */
export function getAutomodReviewLabel(t: Translator): string {
	return `**${t('events/moderation:reviewSectionTitle')}**\n${t('events/moderation:reviewSectionDescription')}`;
}

/**
 * What a log of a rule is: an embed, or a message made of components that is not sent yet.
 */
interface ComponentsLogMessage {
	components: Array<APIMessageTopLevelComponent>;
}

/**
 * Puts the review menu in the container of a log made of components, which is the only kind of message that takes it
 * (an embed cannot be sent with them, see {@linkcode embedToLogOptions}): a separator, then a section whose text says
 * what the menu is for and whose accessory is the menu.
 *
 * @remarks Discord counts the text of every component of a container against the 4000 characters of a message. When
 * the log has no container, or the text of the section would not fit, the menu goes in a row of its own under the log,
 * which has no text.
 *
 * @param message - The log.
 * @param menu - The menu, {@linkcode getAutomodReviewMenu}.
 * @param label - The text next to the menu.
 */
export function withAutomodReviewMenu<Message extends ComponentsLogMessage>(
	message: Message,
	menu: APIOverflowMenuComponent,
	label: string
): Message {
	const index = message.components.findLastIndex((component) => component.type === ComponentType.Container);
	const container = index === -1 ? null : (message.components[index] as APIContainerComponent);
	if (container === null || getTextLength(container) + label.length > MaximumLogMessageLength) {
		const row: APIActionRowComponent<APIOverflowMenuComponent> = { type: ComponentType.ActionRow, components: [menu] };
		return { ...message, components: [...message.components, row] };
	}

	const section: APISectionComponent = {
		type: ComponentType.Section,
		components: [{ type: ComponentType.TextDisplay, content: label }],
		accessory: menu
	};
	const components = message.components.with(index, {
		...container,
		components: [...container.components, { type: ComponentType.Separator }, section]
	});
	return { ...message, components };
}

/**
 * The characters of text a container holds, which Discord counts against the 4000 of a message.
 */
function getTextLength(container: APIContainerComponent): number {
	let length = 0;
	for (const component of container.components) {
		if (component.type === ComponentType.TextDisplay) {
			length += component.content.length;
		} else if (component.type === ComponentType.Section) {
			length += component.components.reduce((total, text) => total + text.content.length, 0);
		}
	}
	return length;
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

	const result = replaceAutomodReviewMenu(components, []);
	return result === null ? null : { ...message, components: result };
}

/**
 * Closes the log of a rule: the menu goes, so nobody acts on it any more, and a line says who closed it, where the menu
 * was (in the container, or under the log when the menu was in a row under it).
 *
 * @param components - The components of the log as Discord sent them.
 * @param note - The line that says who closed it, which pings nobody: the log is edited with no allowed mentions.
 * @returns The components of the log, `null` when it has no menu, which is a log that is already closed.
 */
export function dismissAutomodReviewLog<Component extends { type: ComponentType }>(
	components: ReadonlyArray<Component>,
	note: string
): Array<Component | APITextDisplayComponent> | null {
	return replaceAutomodReviewMenu(components, [{ type: ComponentType.TextDisplay, content: `-# ${note}` }]);
}

/**
 * Puts `replacement` where the review menu of a log is: in place of its section and the separator before it in a
 * container, or in place of the row under the log.
 *
 * @returns The components, `null` when the log has no menu.
 */
function replaceAutomodReviewMenu<Component, Replacement>(
	components: ReadonlyArray<Component>,
	replacement: ReadonlyArray<Replacement>
): Array<Component | Replacement> | null {
	let found = false;
	const result: Array<Component | Replacement> = [];
	for (const component of components) {
		if (isReviewMenuRow(component)) {
			found = true;
			result.push(...replacement);
			continue;
		}

		const inner = getContainerComponents(component);
		const index = inner?.findIndex(isReviewMenuSection) ?? -1;
		if (inner === null || index === -1) {
			result.push(component);
			continue;
		}

		found = true;
		const from = index > 0 && isOfType(inner[index - 1], ComponentType.Separator) ? index - 1 : index;
		result.push({ ...component, components: [...inner.slice(0, from), ...replacement, ...inner.slice(index + 1)] });
	}
	return found ? result : null;
}

function isOfType(component: unknown, type: ComponentType): boolean {
	return typeof component === 'object' && component !== null && 'type' in component && component.type === type;
}

function getContainerComponents(component: unknown): ReadonlyArray<unknown> | null {
	if (!isOfType(component, ComponentType.Container)) {
		return null;
	}
	const { components } = component as { components?: unknown };
	return Array.isArray(components) ? components : null;
}

function isReviewMenuSection(component: unknown): boolean {
	if (!isOfType(component, ComponentType.Section)) {
		return false;
	}
	const { accessory } = component as { accessory?: unknown };
	return isOfType(accessory, ComponentType.OverflowMenu);
}

function isReviewMenuRow(component: unknown): boolean {
	if (!isOfType(component, ComponentType.ActionRow)) {
		return false;
	}
	const { components } = component as { components?: Array<{ type?: unknown }> };
	return components?.some((inner) => inner.type === ComponentType.OverflowMenu) ?? false;
}
