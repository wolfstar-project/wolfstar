import type { AntiRaidMode } from '#lib/moderation/antiraid/mode';
import type { AntiRaidResponseReport, AntiRaidStepResult } from '#lib/moderation/antiraid/response';
import { formatAntiNukeSeconds } from '#lib/moderation/antinuke/render';
import type { Translator } from '#lib/structures/commands/utils';
import { Colors } from '#utils/constants';
import { Emojis } from '#utils/emojis';
import { time, TimestampStyles, roleMention, userMention } from '@discordjs/formatters';
import { ComponentType, MessageFlags, SeparatorSpacingSize } from 'discord-api-types/v10';
import type { APIComponentInContainer, APIMessageTopLevelComponent, RESTPostAPIChannelMessageJSONBody, Snowflake } from 'discord-api-types/v10';

const Root = 'events/anti-raid';

type AntiRaidMessage = Pick<RESTPostAPIChannelMessageJSONBody, 'components' | 'flags' | 'allowed_mentions'>;

/**
 * Whether the members who join during a raid mode are held at the checkpoint or kicked.
 */
export type AntiRaidResponse = 'Kick' | 'Checkpoint' | 'CheckpointOff';

/**
 * What the Anti-Raid does to the members who join in raid mode, from the settings: the checkpoint only works when the
 * Join Guard has it on.
 */
export function getAntiRaidResponse(settings: { antiRaidKickMembers: boolean }, checkpoint: boolean): AntiRaidResponse {
	if (settings.antiRaidKickMembers) {
		return 'Kick';
	}
	return checkpoint ? 'Checkpoint' : 'CheckpointOff';
}

/**
 * The lines that tell how a raid mode started.
 */
export function getAntiRaidTriggerLine(t: Translator, mode: AntiRaidMode): string {
	return mode.trigger.kind === 'Automatic'
		? t(`${Root}:triggerAutomatic`, { joins: mode.trigger.joins })
		: t(`${Root}:triggerManual`, { moderator: userMention(mode.trigger.moderatorId) });
}

function getResponseLine(t: Translator, response: AntiRaidResponse): string {
	switch (response) {
		case 'Kick':
			return t(`${Root}:responseKick`);
		case 'Checkpoint':
			return t(`${Root}:responseCheckpoint`);
		case 'CheckpointOff':
			return t(`${Root}:responseCheckpointOff`);
	}
}

function container(accent: number, title: string, ...blocks: ReadonlyArray<ReadonlyArray<string>>): APIMessageTopLevelComponent {
	const components: Array<APIComponentInContainer> = [{ type: ComponentType.TextDisplay, content: title }];
	for (const lines of blocks.filter((block) => block.length > 0)) {
		components.push(
			{ type: ComponentType.Separator, divider: true, spacing: SeparatorSpacingSize.Small },
			{ type: ComponentType.TextDisplay, content: lines.join('\n') }
		);
	}
	return { type: ComponentType.Container, accent_color: accent, components };
}

/**
 * The message that tells a raid mode started.
 *
 * @param t - The function to translate with, in the language of the guild.
 * @param mode - The raid mode.
 * @param response - What is done to the members who join meanwhile.
 * @param alertRoleId - The role to mention, `null` for none.
 * @param report - What came of each step raid mode ran on the server.
 */
export function renderAntiRaidStarted(
	t: Translator,
	mode: AntiRaidMode,
	response: AntiRaidResponse,
	alertRoleId: Snowflake | null,
	report: AntiRaidResponseReport = []
): AntiRaidMessage {
	const components: Array<APIMessageTopLevelComponent> = [];
	if (alertRoleId !== null) {
		components.push({ type: ComponentType.TextDisplay, content: roleMention(alertRoleId) });
	}
	components.push(
		container(
			Colors.Red,
			`## ${Emojis.ModuleAntiRaid} ${t(`${Root}:startedTitle`)}`,
			[
				getAntiRaidTriggerLine(t, mode),
				getResponseLine(t, response),
				t(`${Root}:endsAt`, {
					time: time(Math.round(mode.endsAt / 1000), TimestampStyles.RelativeTime),
					duration: formatAntiNukeSeconds(Math.round((mode.endsAt - mode.startedAt) / 1000))
				})
			],
			getAntiRaidResponseLines(t, report, 'start')
		)
	);

	return {
		components,
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: alertRoleId === null ? { parse: [] } : { parse: [], roles: [alertRoleId] }
	};
}

/**
 * The message that tells a raid mode ended.
 *
 * @param t - The function to translate with, in the language of the guild.
 * @param mode - The raid mode that ended.
 * @param by - The moderator who ended it, `null` when its time ran out.
 * @param restored - What came of giving back what raid mode changed on the server.
 * @param now - When it ended, in milliseconds.
 */
export function renderAntiRaidEnded(
	t: Translator,
	mode: AntiRaidMode,
	by: Snowflake | null,
	restored: AntiRaidResponseReport = [],
	now = Date.now()
): AntiRaidMessage {
	const seconds = Math.max(1, Math.round((Math.min(now, mode.endsAt) - mode.startedAt) / 1000));
	return {
		components: [
			container(
				Colors.Green,
				`## ${Emojis.ModuleAntiRaid} ${t(`${Root}:endedTitle`)}`,
				[
					by === null ? t(`${Root}:endedExpired`) : t(`${Root}:endedManual`, { moderator: userMention(by) }),
					t(`${Root}:lasted`, { duration: formatAntiNukeSeconds(seconds) })
				],
				getAntiRaidResponseLines(t, restored, 'end')
			)
		],
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] }
	};
}

function getStepStatus(t: Translator, { step, outcome }: AntiRaidStepResult, phase: 'start' | 'end'): string {
	switch (outcome.kind) {
		case 'Done':
			return phase === 'start' ? t(`${Root}:start${step}Done`) : t(`${Root}:endDone`);
		case 'Already':
			return phase === 'start' ? t(`${Root}:startAlready`) : t(`${Root}:endAlready`);
		case 'Failed':
			return phase === 'start' ? t(`${Root}:startFailed`) : t(`${Root}:endFailed`);
		case 'Blocked':
			return outcome.block.kind === 'NoChannels'
				? t(`${Root}:noChannels`)
				: t(`${Root}:missingPermission`, { permission: t(`permissions:${outcome.block.permission}`) });
		case 'Channels': {
			const counts = { done: outcome.done, already: outcome.already, failed: outcome.failed };
			return phase === 'start' ? t(`${Root}:startChannels`, counts) : t(`${Root}:endChannels`, counts);
		}
	}
}

/**
 * The lines that tell what came of each step raid mode ran on the server, when it started or when it ended.
 *
 * @param t - The function to translate with.
 * @param report - What came of each step.
 * @param phase - Whether the steps changed the server (`start`) or gave it back (`end`).
 * @returns The lines, none when no step ran.
 */
export function getAntiRaidResponseLines(t: Translator, report: AntiRaidResponseReport, phase: 'start' | 'end'): Array<string> {
	if (report.length === 0) {
		return [];
	}
	return [
		`**${t(phase === 'start' ? `${Root}:responseStartTitle` : `${Root}:responseEndTitle`)}**`,
		...report.map((entry) => `- **${t(`${Root}:step${entry.step}`)}**: ${getStepStatus(t, entry, phase)}`)
	];
}
