import { readSettings } from '#lib/database';
import { endAntiRaidMode } from '#lib/moderation/antiraid/mode';
import type { AntiRaidMode } from '#lib/moderation/antiraid/mode';
import { restoreAntiRaidResponse } from '#lib/moderation/antiraid/respond';
import type { AntiRaidChange, AntiRaidResponseReport } from '#lib/moderation/antiraid/response';
import { getAntiRaidResponse, renderAntiRaidEnded, renderAntiRaidStarted } from '#lib/moderation/antiraid/render';
import { canVerificationHold } from '#lib/verification/flow';
import { readVerificationConfig } from '#lib/verification/store';
import { createTranslator } from '#lib/structures/commands/utils';
import { container } from '@wolfstar/http-framework';
import { fetchT } from '@wolfstar/plugin-i18next';
import type { GuildVerificationLevel, Snowflake } from 'discord-api-types/v10';
import type { AntiRaidSettings } from 'wolfstar-database';

/**
 * The ID of the job that ends the raid mode that started at a time: a mode that ends early and starts again has
 * another one, so the job of the first never ends the second.
 */
function getAntiRaidEndTaskId(guildId: Snowflake, startedAt: number) {
	return `antiraid-end-${guildId}-${startedAt}`;
}

/**
 * Schedules the end of a raid mode, which gives back what it changed on the server and says so in the log channel. The
 * mode ends by itself when its time runs out whether the job runs or not.
 *
 * @param guildId - The guild.
 * @param mode - The raid mode.
 * @param verification - The change of the verification level, which the job carries too: a level left raised is the
 * one change of raid mode nothing else gives back (the lockdowns have their own job, the pause of Discord ends by
 * itself).
 */
export async function scheduleAntiRaidEnd(
	guildId: Snowflake,
	mode: AntiRaidMode,
	verification: AntiRaidChange<GuildVerificationLevel> | null = null
) {
	await container.tasks.create(
		{ name: 'antiRaidEnd', payload: { guildId, startedAt: mode.startedAt, verification } },
		{
			repeated: false,
			delay: Math.max(0, mode.endsAt - Date.now()),
			customJobOptions: { jobId: getAntiRaidEndTaskId(guildId, mode.startedAt), removeOnComplete: true, removeOnFail: true }
		}
	);
}

/**
 * Removes the job that ends a raid mode, for a mode a moderator ended. A job that cannot be removed does nothing when it
 * runs, since the mode is gone: the failure is only logged.
 */
async function cancelAntiRaidEnd(guildId: Snowflake, startedAt: number) {
	try {
		await container.tasks.delete(getAntiRaidEndTaskId(guildId, startedAt));
	} catch (error) {
		container.logger.error(`[AntiRaid] Could not remove the job that ends the raid mode of ${guildId}:`, error);
	}
}

/**
 * Sends a message to the log channel of the Anti-Raid, when there is one. A channel the bot cannot post in is only logged.
 */
async function sendToLogChannel(guildId: Snowflake, channelId: Snowflake | null, body: ReturnType<typeof renderAntiRaidEnded>) {
	if (channelId === null) {
		container.logger.debug(`[AntiRaid] ${guildId}: no log channel to tell`);
		return;
	}

	try {
		await container.gatewayClient.api.channels.createMessage(channelId, body);
	} catch (error) {
		container.logger.error(`[AntiRaid] Could not tell ${channelId} of ${guildId}:`, error);
	}
}

/**
 * Tells the log channel that a raid mode started, mentioning the alert role, with what came of each step it ran on the
 * server.
 */
export async function announceAntiRaidStart(guildId: Snowflake, mode: AntiRaidMode, settings: AntiRaidSettings, report: AntiRaidResponseReport = []) {
	if (settings.antiRaidLogChannel === null) {
		return;
	}

	const guild = await container.gatewayClient.guilds.fetch(guildId);
	const [t, verification] = await Promise.all([fetchT(guild), readVerificationConfig(guildId)]);
	const response = getAntiRaidResponse(settings, canVerificationHold(verification));
	await sendToLogChannel(
		guildId,
		settings.antiRaidLogChannel,
		renderAntiRaidStarted(createTranslator(t), mode, response, settings.antiRaidAlertRole, report)
	);
}

/**
 * Ends the raid mode of a guild, gives back what it changed on the server and tells the log channel.
 *
 * @remarks What raid mode changed is given back even when the mode is already gone (the job ran late, or a moderator
 * ends one whose end could not give everything back), since nothing else would.
 *
 * @param guildId - The guild.
 * @param startedAt - When the mode to end started, for the job of a raid mode that may already be over.
 * @param by - The moderator who ended it, `null` when its time ran out.
 * @param verification - The change of the verification level the job carries, for when Redis lost it.
 * @returns Whether there was a raid mode to end.
 */
export async function finishAntiRaid(
	guildId: Snowflake,
	startedAt?: number,
	by: Snowflake | null = null,
	verification: AntiRaidChange<GuildVerificationLevel> | null = null
): Promise<boolean> {
	const mode = await endAntiRaidMode(guildId, startedAt);
	const restored = await restoreAntiRaidResponse(guildId, startedAt ?? mode?.startedAt, verification);
	if (mode === null) {
		if (restored.length > 0) {
			container.logger.info(`[AntiRaid] Gave back what an earlier raid mode changed in ${guildId}`);
		}
		return false;
	}

	if (by !== null) {
		await cancelAntiRaidEnd(guildId, mode.startedAt);
	}
	container.logger.info(`[AntiRaid] The raid mode of ${guildId} ended${by === null ? '' : ` by ${by}`}`);

	const guild = await container.gatewayClient.guilds.fetch(guildId);
	const { antiRaidLogChannel } = await readSettings(guild);
	const t = createTranslator(await fetchT(guild));
	await sendToLogChannel(guildId, antiRaidLogChannel, renderAntiRaidEnded(t, mode, by, restored));
	return true;
}
