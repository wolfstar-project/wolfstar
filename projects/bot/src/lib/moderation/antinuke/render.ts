import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { formatGuildTimestamp } from '#utils/functions';
import { Emojis, type EmojiKey } from '#utils/emojis';
import { inlineCode, messageLink, roleMention, time, TimestampStyles, userMention } from '@discordjs/formatters';
import { cutText } from '@sapphire/utilities';
import { encodeCustomId } from '@wolfstar/http-framework-utilities';
import {
	AuditLogEvent,
	ButtonStyle,
	ComponentType,
	MessageFlags,
	SeparatorSpacingSize,
	type APIComponentInContainer,
	type APIMessageTopLevelComponent,
	type RESTPostAPIChannelMessageJSONBody,
	type Snowflake
} from 'discord-api-types/v10';
import type { AntiNukeCategory, AntiNukeIncident, AntiNukePunishment } from 'wolfstar-database';

const Root = 'events/anti-nuke';
const AccentColor = 0xed4245;
const ClosedAccentColor = 0x4f545c;

/**
 * The most actions an incident message lists: the others are counted.
 */
const MaximumListedActions = 10;

/**
 * The name of the interaction handler of the buttons of an incident, which is also the first part of their custom ID:
 * `antinuke.<guildId>.<verb>:<incidentId>`.
 */
export const AntiNukeHandlerName = 'antinuke';

/**
 * What a button of an incident does: give the roles back, or dismiss it.
 */
export type AntiNukeIncidentVerb = 'giveBack' | 'dismiss';

/**
 * The custom ID of a button of an incident.
 */
export function encodeAntiNukeIncidentId(guildId: Snowflake, verb: AntiNukeIncidentVerb, incidentId: string) {
	return encodeCustomId(AntiNukeHandlerName, guildId, `${verb}:${incidentId}`);
}

/**
 * Reads what a button of an incident does from the action of its custom ID.
 *
 * @returns The verb and the incident, `null` when the action is not one of them.
 */
export function decodeAntiNukeIncidentAction(action: string): { verb: AntiNukeIncidentVerb; incidentId: string } | null {
	const [verb, incidentId, ...rest] = action.split(':');
	if (rest.length > 0 || incidentId === undefined || !/^\d+$/.test(incidentId)) return null;
	return verb === 'giveBack' || verb === 'dismiss' ? { verb, incidentId } : null;
}

/**
 * Writes a number of seconds as the commands take it: `90s`, `5m`, `2h`, `1d`.
 */
export function formatAntiNukeSeconds(seconds: number): string {
	const units = [
		['d', 86_400],
		['h', 3600],
		['m', 60]
	] as const;
	for (const [unit, size] of units) {
		if (seconds >= size && seconds % size === 0) return `${seconds / size}${unit}`;
	}
	return `${seconds}s`;
}

/**
 * The most characters of a name an incident shows.
 */
const MaximumNameLength = 64;

/**
 * Writes a name that whoever crossed the threshold chose (a channel, a role, the server) so that nothing in it is read
 * as Markdown: in inline code, which shows a masked link, a heading or a mention as the text it is, cut to
 * {@linkcode MaximumNameLength} characters. A backtick, which would close the code, is replaced by a look-alike.
 */
export function formatAntiNukeName(name: string): string {
	const text = cutText(name.replaceAll('`', '\u02CB').replaceAll(/\s+/g, ' ').trim(), MaximumNameLength);
	return inlineCode(text.length === 0 ? '\u200B' : text);
}

/**
 * The emoji of each category, next to its name. The keys are read when a message is rendered: `Emojis` is only filled
 * once the application emojis are loaded, after this module is imported.
 */
export const AntiNukeCategoryEmojis = {
	Channels: 'AntiNukeChannels',
	Roles: 'AntiNukeRoles',
	Members: 'Member',
	Webhooks: 'AntiNukeWebhooks',
	Expressions: 'AntiNukeExpressions',
	Bots: 'AntiNukeBots',
	Server: 'AntiNukeServer'
} as const satisfies Record<AntiNukeCategory, EmojiKey>;

/**
 * The key of the name of a category.
 */
export function getAntiNukeCategoryKey(category: AntiNukeCategory): TranslationKey {
	return `${Root}:category${category}`;
}

/**
 * The key of what a punishment does, as "I could not …" ends.
 */
export function getAntiNukePunishmentKey(punishment: AntiNukePunishment): TranslationKey {
	return `${Root}:punishment${punishment}`;
}

/**
 * The actions an incident names, by their audit log event.
 */
const ActionKeys: Readonly<Partial<Record<AuditLogEvent, TranslationKey>>> = {
	[AuditLogEvent.ChannelCreate]: `${Root}:actionChannelCreate`,
	[AuditLogEvent.ChannelUpdate]: `${Root}:actionChannelUpdate`,
	[AuditLogEvent.ChannelDelete]: `${Root}:actionChannelDelete`,
	[AuditLogEvent.ChannelOverwriteCreate]: `${Root}:actionChannelOverwriteCreate`,
	[AuditLogEvent.ChannelOverwriteUpdate]: `${Root}:actionChannelOverwriteUpdate`,
	[AuditLogEvent.ChannelOverwriteDelete]: `${Root}:actionChannelOverwriteDelete`,
	[AuditLogEvent.RoleCreate]: `${Root}:actionRoleCreate`,
	[AuditLogEvent.RoleUpdate]: `${Root}:actionRoleUpdate`,
	[AuditLogEvent.RoleDelete]: `${Root}:actionRoleDelete`,
	[AuditLogEvent.MemberKick]: `${Root}:actionMemberKick`,
	[AuditLogEvent.MemberPrune]: `${Root}:actionMemberPrune`,
	[AuditLogEvent.MemberBanAdd]: `${Root}:actionMemberBanAdd`,
	[AuditLogEvent.WebhookCreate]: `${Root}:actionWebhookCreate`,
	[AuditLogEvent.WebhookUpdate]: `${Root}:actionWebhookUpdate`,
	[AuditLogEvent.WebhookDelete]: `${Root}:actionWebhookDelete`,
	[AuditLogEvent.EmojiDelete]: `${Root}:actionEmojiDelete`,
	[AuditLogEvent.StickerDelete]: `${Root}:actionStickerDelete`,
	[AuditLogEvent.SoundboardSoundDelete]: `${Root}:actionSoundboardSoundDelete`,
	[AuditLogEvent.BotAdd]: `${Root}:actionBotAdd`,
	[AuditLogEvent.GuildUpdate]: `${Root}:actionGuildUpdate`
};

/**
 * What the incident message needs besides the incident.
 */
export interface AntiNukeIncidentView {
	readonly incident: AntiNukeIncident;
	/**
	 * Whether the executor is an app.
	 */
	readonly bot: boolean;
	/**
	 * How many actions they made within the window, which may be more than the incident lists.
	 */
	readonly count: number;
	/**
	 * The window of the policy, in seconds.
	 */
	readonly window: number;
	/**
	 * How long a timeout lasts, in seconds.
	 */
	readonly duration: number | null;
	/**
	 * Where the message goes, which decides what it holds besides the incident.
	 */
	readonly surface: AntiNukeIncidentSurface;
	readonly timeFormat?: string;
}

/**
 * Where the message of an incident goes:
 * - `log`: `anti-nuke.log-channel`, with the alert role and the buttons that close the incident.
 * - `directMessage`: the owner of the server, who reads it out of the server: it names the server, and links to the
 *   incident in the log channel (or to the server when it has none), since its buttons are only there.
 */
export type AntiNukeIncidentSurface =
	| { readonly kind: 'log'; readonly alertRoleId: Snowflake | null }
	| { readonly kind: 'directMessage'; readonly guildName: string };

/**
 * Builds the message of an incident: who crossed a threshold, what they did, what the bot did, and, while the incident
 * is open, the buttons to give the roles back and to dismiss it. A closed incident says who closed it, and has none.
 *
 * @param t - The function to translate with, in the language of the guild.
 * @param view - The incident and what the message needs besides.
 */
export function renderAntiNukeIncident(
	t: Translator,
	view: AntiNukeIncidentView
): Pick<RESTPostAPIChannelMessageJSONBody, 'components' | 'flags' | 'allowed_mentions'> {
	const { incident } = view;
	const block = (...lines: string[]): APIComponentInContainer[] => [
		{ type: ComponentType.Separator, divider: true, spacing: SeparatorSpacingSize.Small },
		{ type: ComponentType.TextDisplay, content: lines.join('\n') }
	];

	const { surface } = view;
	const direct = surface.kind === 'directMessage';
	const footer = {
		id: incident.id,
		time: formatGuildTimestamp(Math.floor(incident.createdAt / 1000), view.timeFormat),
		guild: direct ? formatAntiNukeName(surface.guildName) : undefined
	};
	const header = [
		`## ${Emojis[AntiNukeCategoryEmojis[incident.category]]} ${t(`${Root}:title`, { category: t(getAntiNukeCategoryKey(incident.category)) })}`,
		`-# ${t(direct ? `${Root}:footerDirectMessage` : `${Root}:footer`, footer)}`
	];
	const content: APIComponentInContainer[] = [
		{ type: ComponentType.TextDisplay, content: header.join('\n') },
		...block(t(view.bot ? `${Root}:executorBot` : `${Root}:executor`, { user: userMention(incident.executorId), id: incident.executorId })),
		...block(...getActionLines(t, view)),
		...block(getOutcomeLine(t, view))
	];

	const closed = incident.resolution !== null;
	if (closed) content.push(...block(getResolutionLine(t, incident)));

	if (direct) {
		content.push({ type: ComponentType.ActionRow, components: [getDirectMessageLink(t, incident)] });
	} else if (!closed) {
		content.push({
			type: ComponentType.ActionRow,
			components: [
				...(incident.takenRoles.length > 0
					? [
							{
								type: ComponentType.Button as const,
								style: ButtonStyle.Success as const,
								label: t(`${Root}:buttonGiveRolesBack`),
								custom_id: encodeAntiNukeIncidentId(incident.guildId, 'giveBack', incident.id)
							}
						]
					: []),
				{
					type: ComponentType.Button,
					style: ButtonStyle.Secondary,
					label: t(`${Root}:buttonDismiss`),
					custom_id: encodeAntiNukeIncidentId(incident.guildId, 'dismiss', incident.id)
				}
			]
		});
	}

	const components: APIMessageTopLevelComponent[] = [];
	const alertRoleId = surface.kind === 'log' && !closed ? surface.alertRoleId : null;
	if (alertRoleId !== null) components.push({ type: ComponentType.TextDisplay, content: roleMention(alertRoleId) });
	components.push({ type: ComponentType.Container, accent_color: closed ? ClosedAccentColor : AccentColor, components: content });

	return {
		components,
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: alertRoleId === null ? { parse: [] } : { parse: [], roles: [alertRoleId] }
	};
}

/**
 * The link of a direct message: to the incident in the log channel, where its buttons are, or to the server when the
 * incident was not sent there.
 */
function getDirectMessageLink(t: Translator, incident: AntiNukeIncident) {
	const logMessage = getLogMessage(incident);
	return {
		type: ComponentType.Button as const,
		style: ButtonStyle.Link as const,
		label: t(logMessage === null ? `${Root}:buttonOpenServer` : `${Root}:buttonOpenIncident`),
		url:
			logMessage === null
				? `https://discord.com/channels/${incident.guildId}`
				: messageLink(logMessage.channelId, logMessage.messageId, incident.guildId)
	};
}

/**
 * The message of an incident in the log channel, where its buttons are: `null` when it was not sent there.
 */
function getLogMessage(incident: AntiNukeIncident): { readonly channelId: Snowflake; readonly messageId: Snowflake } | null {
	return incident.channelId === null || incident.messageId === null ? null : { channelId: incident.channelId, messageId: incident.messageId };
}

function getActionLines(t: Translator, view: AntiNukeIncidentView): string[] {
	const { entries } = view.incident;
	const lines = [t(`${Root}:actionsDone`, { count: Math.max(view.count, entries.length), window: formatAntiNukeSeconds(view.window) })];
	for (const entry of entries.slice(0, MaximumListedActions)) {
		const action = t(ActionKeys[entry.action as AuditLogEvent] ?? `${Root}:actionUnknown`);
		const target = entry.targetName === null ? (entry.targetId ?? null) : `${formatAntiNukeName(entry.targetName)} (${entry.targetId ?? '?'})`;
		lines.push(target === null ? t(`${Root}:actionLineNoTarget`, { action }) : t(`${Root}:actionLine`, { action, target }));
	}

	const more = Math.max(view.count, entries.length) - Math.min(entries.length, MaximumListedActions);
	if (more > 0) lines.push(t(`${Root}:actionsMore`, { count: more }));
	return lines;
}

function getOutcomeLine(t: Translator, view: AntiNukeIncidentView): string {
	const { incident } = view;
	const punishment = incident.punishment ?? 'StripRoles';
	if (incident.outcome === 'Reported') return t(`${Root}:outcomeReported`, { reason: describeDetail(t, incident.detail) });
	if (incident.outcome === 'Failed') {
		return t(`${Root}:outcomeFailed`, { punishment: t(getAntiNukePunishmentKey(punishment)), reason: describeDetail(t, incident.detail) });
	}

	switch (punishment) {
		case 'StripRoles': {
			if (incident.takenRoles.length === 0) return t(`${Root}:outcomeStripRolesNone`);
			const key =
				view.surface.kind === 'log'
					? `${Root}:outcomeStripRoles`
					: getLogMessage(incident) === null
						? `${Root}:outcomeStripRolesNoLog`
						: `${Root}:outcomeStripRolesLinked`;
			return t(key, { count: incident.takenRoles.length });
		}
		case 'Kick':
			return t(`${Root}:outcomeKick`, { caseId: incident.caseId });
		case 'Ban':
			return t(`${Root}:outcomeBan`, { caseId: incident.caseId });
		case 'Timeout':
			return t(`${Root}:outcomeTimeout`, { caseId: incident.caseId, duration: formatAntiNukeSeconds(view.duration ?? 3600) });
	}
}

/**
 * The detail of an incident the bot could not act on, as {@linkcode describeAntiNukeProblem} and the errors write it:
 * the name of a problem, `refused:<what Discord said>`, or `failed`.
 */
function describeDetail(t: Translator, detail: string | null): string {
	if (detail === null || detail === 'failed') return t(`${Root}:errorFailed`);
	if (detail.startsWith('refused:')) return t(`${Root}:errorRefused`, { error: detail.slice('refused:'.length) });

	switch (detail) {
		case 'owner':
			return t(`${Root}:problemOwner`);
		case 'gone':
			return t(`${Root}:problemGone`);
		case 'above':
			return t(`${Root}:problemAbove`);
		case 'missingPermission':
			return t(`${Root}:problemMissingPermission`);
		case 'unwatchedBot':
			return t(`${Root}:problemUnwatchedBot`);
		default:
			return t(`${Root}:errorFailed`);
	}
}

function getResolutionLine(t: Translator, incident: AntiNukeIncident): string {
	const user = incident.resolvedBy === null ? '?' : userMention(incident.resolvedBy);
	const when = incident.resolvedAt === null ? '' : time(Math.floor(incident.resolvedAt / 1000), TimestampStyles.RelativeTime);
	return t(incident.resolution === 'RolesReturned' ? `${Root}:resolvedRolesReturned` : `${Root}:resolvedDismissed`, { user, time: when });
}
