import { readSettings } from '#lib/database';
import { getAntiRaidMode } from '#lib/moderation/antiraid/mode';
import { getBlockedAntiRaidSteps } from '#lib/moderation/antiraid/response';
import type { AntiRaidBotPermissions } from '#lib/moderation/antiraid/response';
import type { AntiRaidMode } from '#lib/moderation/antiraid/mode';
import { getAntiRaidResponse, getAntiRaidTriggerLine } from '#lib/moderation/antiraid/render';
import { formatAntiNukeSeconds } from '#lib/moderation/antinuke/render';
import { readAntiRaidSettings } from '#lib/moderation/antiraid/store';
import { canVerificationHold } from '#lib/verification/flow';
import { readVerificationConfig } from '#lib/verification/store';
import type { Translator } from '#lib/structures/commands/utils';
import { Emojis } from '#utils/emojis';
import { renderStatus } from '#utils/status';
import { channelMention, roleMention, time, TimestampStyles } from '@discordjs/formatters';
import { container } from '@wolfstar/http-framework';
import { ComponentType, MessageFlags, PermissionFlagsBits, SeparatorSpacingSize } from 'discord-api-types/v10';
import type { APIComponentInContainer, Snowflake } from 'discord-api-types/v10';
import type { AntiRaidSettings } from 'wolfstar-database';

export const AntiRaidRoot = 'commands/anti-raid';
const Root = AntiRaidRoot;

/**
 * What the summary of the Anti-Raid shows: how it is set up, the raid mode when there is one and what keeps it from
 * acting.
 */
export interface AntiRaidSummary {
	readonly settings: AntiRaidSettings;
	readonly mode: AntiRaidMode | null;
	/** Whether the verification, which holds the members in raid mode, is on and has a stage for the flagged ones. */
	readonly canHold: boolean;
	/** The permissions the bot lacks for what raid mode does to the members, without which it cannot act. */
	readonly missingKick: boolean;
	/** The permissions of the server the steps of raid mode need, as the bot has them. */
	readonly permissions: AntiRaidBotPermissions;
	/** How many channels `moderation.lockdown-channels` lists, which the lockdown and the slowmode change. */
	readonly lockdownChannels: number;
}

/**
 * Reads everything the summary of the Anti-Raid shows.
 *
 * @param guildId - The guild.
 */
export async function readAntiRaidSummary(guildId: Snowflake): Promise<AntiRaidSummary> {
	const [settings, mode, verification, me, guildSettings] = await Promise.all([
		readAntiRaidSettings(guildId),
		getAntiRaidMode(guildId),
		readVerificationConfig(guildId),
		container.gatewayClient.members.fetchMe(guildId),
		readSettings(guildId)
	]);
	const permissions = await me.fetchPermissions();
	return {
		settings,
		mode,
		canHold: canVerificationHold(verification),
		missingKick: settings.antiRaidKickMembers && !permissions.has(PermissionFlagsBits.KickMembers),
		permissions: {
			manageGuild: permissions.has(PermissionFlagsBits.ManageGuild),
			manageChannels: permissions.has(PermissionFlagsBits.ManageChannels),
			manageRoles: permissions.has(PermissionFlagsBits.ManageRoles)
		},
		lockdownChannels: guildSettings.moderationLockdownChannels.length
	};
}

function getOnOff(t: Translator, value: boolean) {
	return t(value ? `${Root}:showOn` : `${Root}:showOff`);
}

/**
 * The summary `/antiraid show` answers with.
 */
export function renderAntiRaidSummary(t: Translator, summary: AntiRaidSummary) {
	const { settings, mode } = summary;
	const response = getAntiRaidResponse(settings, summary.canHold);
	const none = t(`${Root}:showNone`);
	const block = (...lines: Array<string>): Array<APIComponentInContainer> => [
		{ type: ComponentType.Separator, divider: true, spacing: SeparatorSpacingSize.Small },
		{ type: ComponentType.TextDisplay, content: lines.join('\n') }
	];

	const problems: Array<string> = [];
	if (settings.antiRaidEnabled && response === 'VerifyOff') {
		problems.push(t(`${Root}:showProblemVerify`));
	}
	if (summary.missingKick) {
		problems.push(t(`${Root}:showProblemKick`));
	}
	if (settings.antiRaidEnabled && settings.antiRaidLogChannel === null) {
		problems.push(t(`${Root}:showProblemLogChannel`));
	}
	for (const { step, block } of getBlockedAntiRaidSteps(settings, summary.permissions, summary.lockdownChannels)) {
		const name = t(`events/anti-raid:step${step}`);
		problems.push(
			block.kind === 'NoChannels'
				? t(`${Root}:showProblemNoChannels`, { step: name })
				: t(`${Root}:showProblemPermission`, { step: name, permission: t(`permissions:${block.permission}`) })
		);
	}

	const status = [
		`## ${Emojis.ModuleAntiRaid} ${t(`${Root}:showTitle`)}`,
		`${settings.antiRaidEnabled ? Emojis.Checked : Emojis.Unchecked} ${t(`${Root}:showStatus`, { status: getOnOff(t, settings.antiRaidEnabled) })}`,
		`${Emojis.Chart} ${t(`${Root}:showThreshold`, { threshold: settings.antiRaidThreshold, window: formatAntiNukeSeconds(settings.antiRaidWindow) })}`,
		`${Emojis.Hourglass} ${t(`${Root}:showDuration`, { duration: formatAntiNukeSeconds(settings.antiRaidDuration) })}`,
		`${Emojis.Member} ${t(`${Root}:showResponse`, { response: t(`${Root}:showResponse${response}`) })}`,
		`${Emojis.LogChannel} ${t(`${Root}:showLogChannel`, { channel: settings.antiRaidLogChannel === null ? none : channelMention(settings.antiRaidLogChannel) })}`,
		`${Emojis.AlertRole} ${t(`${Root}:showAlertRole`, { role: settings.antiRaidAlertRole === null ? none : roleMention(settings.antiRaidAlertRole) })}`
	];

	const components: Array<APIComponentInContainer> = [
		{ type: ComponentType.TextDisplay, content: status.join('\n') },
		...block(
			`### ${Emojis.Lock} ${t(`${Root}:showServerTitle`)}`,
			`${Emojis.Chat} ${t(`${Root}:showNativeBlock`, { status: getOnOff(t, settings.antiRaidNativeBlock) })}`,
			`${Emojis.ShieldMember} ${t(`${Root}:showVerification`, { status: getOnOff(t, settings.antiRaidRaiseVerification) })}`,
			`${Emojis.Lock} ${t(`${Root}:showLockdown`, { status: getOnOff(t, settings.antiRaidLockdown) })}`,
			`${Emojis.Timer} ${t(`${Root}:showSlowmode`, {
				slowmode: settings.antiRaidSlowmode === 0 ? getOnOff(t, false) : formatAntiNukeSeconds(settings.antiRaidSlowmode)
			})}`
		),
		...block(
			`### ${Emojis.Flag} ${t(`${Root}:showRaidModeTitle`)}`,
			...(mode === null
				? [t(`${Root}:showNoRaidMode`)]
				: [
						t(`${Root}:showRaidMode`, { time: time(Math.round(mode.endsAt / 1000), TimestampStyles.RelativeTime) }),
						getAntiRaidTriggerLine(t, mode)
					])
		)
	];
	if (problems.length > 0) {
		components.push(...block(`### ${Emojis.Warning} ${t(`${Root}:showProblemsTitle`)}`, ...problems));
	}

	return {
		components: [{ type: ComponentType.Container as const, components }],
		flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
		allowed_mentions: { parse: [] }
	};
}

/**
 * The answer of a command that cannot do what it is asked while the module is off.
 */
export function renderAntiRaidOff(t: Translator) {
	return renderStatus('error', t(`${Root}:notEnabled`));
}
