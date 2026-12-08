import { formatAntiNukeSeconds, getAntiNukeCategoryKey } from '#lib/moderation/antinuke/render';
import { AntiNukePunishmentPermissions } from '#lib/moderation/antinuke/punish';
import { resolveAntiNukePolicy, type AntiNukeConfig } from '#lib/moderation/antinuke/store';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { Emojis, type EmojiKey } from '#utils/emojis';
import { channelMention, roleMention, time, TimestampStyles, userMention } from '@discordjs/formatters';
import { container } from '@wolfstar/http-framework';
import {
	ComponentType,
	MessageFlags,
	PermissionFlagsBits,
	SeparatorSpacingSize,
	type APIComponentInContainer,
	type Snowflake
} from 'discord-api-types/v10';
import { AntiNukeCategories, type AntiNukeCategory, type AntiNukeIncident, type AntiNukePolicy, type AntiNukePunishment } from 'wolfstar-database';

export const AntiNukeRoot = 'commands/anti-nuke';
const Root = AntiNukeRoot;

/**
 * The names of the punishments, as the choices of `/antinuke policy` and the summary show them.
 */
export const AntiNukePunishmentKeys = {
	StripRoles: `${Root}:punishmentStripRoles`,
	Timeout: `${Root}:punishmentTimeout`,
	Kick: `${Root}:punishmentKick`,
	Ban: `${Root}:punishmentBan`
} as const satisfies Record<AntiNukePunishment, TranslationKey>;

/**
 * The punishments the enabled policies of a guild take that the bot lacks the permission for, and whether it cannot
 * read the audit log, without which it counts nothing.
 *
 * @param guildId - The guild.
 * @param policies - The policies the guild is held to.
 */
export async function readAntiNukePermissionProblems(
	guildId: Snowflake,
	policies: readonly AntiNukePolicy[]
): Promise<{ readonly auditLog: boolean; readonly punishments: readonly AntiNukePunishment[] }> {
	const me = await container.gatewayClient.members.fetchMe(guildId);
	const permissions = await me.fetchPermissions();
	const used = new Set(policies.filter((policy) => policy.enabled).map((policy) => policy.punishment));
	return {
		auditLog: !permissions.has(PermissionFlagsBits.ViewAuditLog),
		punishments: [...used].filter((punishment) => !permissions.has(AntiNukePunishmentPermissions[punishment]))
	};
}

/**
 * The emoji of each category of the policies, next to its name. The keys are read when the policy is formatted:
 * `Emojis` is only filled once the application emojis are loaded, after this module is imported.
 */
const AntiNukeCategoryEmojis = {
	Channels: 'AntiNukeChannels',
	Roles: 'AntiNukeRoles',
	Members: 'Member',
	Webhooks: 'AntiNukeWebhooks',
	Expressions: 'AntiNukeExpressions',
	Bots: 'AntiNukeBots',
	Server: 'AntiNukeServer'
} as const satisfies Record<AntiNukeCategory, EmojiKey>;

/**
 * Describes a policy in one line: its threshold, its window and its punishment.
 */
export function formatAntiNukePolicy(t: Translator, policy: AntiNukePolicy): string {
	const name = t(getAntiNukeCategoryKey(policy.category));
	const category = `${Emojis[AntiNukeCategoryEmojis[policy.category]]} ${name}`;
	if (!policy.enabled) return t(`${Root}:showPolicyDisabled`, { category });

	const punishment = t(AntiNukePunishmentKeys[policy.punishment]);
	return t(`${Root}:showPolicy`, {
		category,
		threshold: policy.threshold,
		window: formatAntiNukeSeconds(policy.window),
		punishment: policy.punishment === 'Timeout' ? `${punishment} (${formatAntiNukeSeconds(policy.duration ?? 3600)})` : punishment
	});
}

function formatIncident(t: Translator, incident: AntiNukeIncident): string {
	const link =
		incident.channelId === null || incident.messageId === null
			? `#${incident.id}`
			: `[#${incident.id}](https://discord.com/channels/${incident.guildId}/${incident.channelId}/${incident.messageId})`;
	return t(`${Root}:showIncident`, {
		incident: link,
		user: userMention(incident.executorId),
		category: t(getAntiNukeCategoryKey(incident.category)),
		outcome: t(`${Root}:outcome${incident.outcome}`),
		time: time(Math.floor(incident.createdAt / 1000), TimestampStyles.RelativeTime)
	});
}

/**
 * What the summary of `/antinuke show` reads.
 */
export interface AntiNukeSummary {
	readonly config: AntiNukeConfig;
	readonly incidents: readonly AntiNukeIncident[];
	readonly problems: Awaited<ReturnType<typeof readAntiNukePermissionProblems>>;
}

/**
 * Builds the summary `/antinuke show` answers with: whether it is on, where it reports, who is immune, the policy of
 * each category, what the bot lacks, and the latest incidents.
 *
 * @param t - The function to translate with, in the language of the user.
 * @param summary - What it reads.
 */
export function renderAntiNukeSummary(t: Translator, summary: AntiNukeSummary) {
	const { settings, policies } = summary.config;
	const none = t(`${Root}:showNone`);
	const block = (...lines: string[]): APIComponentInContainer[] => [
		{ type: ComponentType.Separator, divider: true, spacing: SeparatorSpacingSize.Small },
		{ type: ComponentType.TextDisplay, content: lines.join('\n') }
	];

	const status = [
		`## ${Emojis.ModuleAntiNuke} ${t(`${Root}:showTitle`)}`,
		`${settings.antiNukeEnabled ? Emojis.Checked : Emojis.Unchecked} ${t(`${Root}:showStatus`, { status: t(settings.antiNukeEnabled ? `${Root}:showOn` : `${Root}:showOff`) })}`,
		`${Emojis.LogChannel} ${t(`${Root}:showLogChannel`, { channel: settings.antiNukeLogChannel === null ? none : channelMention(settings.antiNukeLogChannel) })}`,
		`${Emojis.AlertRole} ${t(`${Root}:showAlertRole`, { role: settings.antiNukeAlertRole === null ? none : roleMention(settings.antiNukeAlertRole) })}`,
		`${Emojis.NotifyOwner} ${t(`${Root}:showNotifyOwner`, { status: t(settings.antiNukeNotifyOwner ? `${Root}:showOn` : `${Root}:showOff`) })}`,
		`${Emojis.WatchBots} ${t(`${Root}:showWatchBots`, { status: t(settings.antiNukeWatchBots ? `${Root}:showOn` : `${Root}:showOff`) })}`,
		`${Emojis.Immune} ${t(`${Root}:showImmune`, {
			users: settings.antiNukeImmuneUsers.length === 0 ? none : settings.antiNukeImmuneUsers.map(userMention).join(', '),
			roles: settings.antiNukeImmuneRoles.length === 0 ? none : settings.antiNukeImmuneRoles.map(roleMention).join(', ')
		})}`
	];

	const resolved = AntiNukeCategories.map((category) => resolveAntiNukePolicy(policies, category));
	const content = [
		{ type: ComponentType.TextDisplay as const, content: status.join('\n') },
		...block(`### ${Emojis.Lock} ${t(`${Root}:showPoliciesTitle`)}`, ...resolved.map((policy) => formatAntiNukePolicy(t, policy)))
	];

	const { problems } = summary;
	if (problems.auditLog || problems.punishments.length > 0) {
		const lines = [`### ${Emojis.Warning} ${t(`${Root}:showProblemsTitle`)}`];
		if (problems.auditLog) lines.push(t(`${Root}:showProblemAuditLog`));
		for (const punishment of problems.punishments) {
			lines.push(t(`${Root}:showProblemPunishment`, { punishment: t(AntiNukePunishmentKeys[punishment]) }));
		}
		content.push(...block(...lines));
	}

	content.push(
		...block(
			`### ${Emojis.History} ${t(`${Root}:showIncidentsTitle`)}`,
			...(summary.incidents.length === 0 ? [t(`${Root}:showIncidentsNone`)] : summary.incidents.map((incident) => formatIncident(t, incident)))
		)
	);

	return {
		components: [{ type: ComponentType.Container as const, components: content }],
		flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
		allowed_mentions: { parse: [] }
	};
}
