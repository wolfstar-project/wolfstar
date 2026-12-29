import { usesComponentsLayout } from '#utils/experiments';
import { readSettings } from '#lib/database/settings/functions';
import { toComponentsLog } from '#lib/moderation/logs/layout';
import { canSendThroughWebhook, getLogWebhookTarget, isWebhookLogKey, sendThroughLogWebhook } from '#lib/moderation/logs/webhooks';
import { withoutAutomodReviewMenu } from '#lib/moderation/automod/review';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import type { AnyChannel, MessageCreateOptions } from '@wolfstar/plugin-gateway';
import type { Snowflake } from 'discord-api-types/v10';

/**
 * A channel of a guild a log can be sent to.
 */
type LogChannel = Extract<AnyChannel, { send: unknown }> & { guildId: string };

/**
 * Sends the message of a log to its channel: through the webhook of the channel when the server turned `logs.webhooks`
 * on, as a regular message of the bot otherwise.
 *
 * @remarks
 *
 * Every log goes through here (the `LoggerManager` and the `guildMessageLog` listener), so the listeners know nothing
 * of the webhooks. A regular message is also what is sent whenever the webhook cannot be used: the key is not one of
 * `WebhookLogKeys` (the moderation log and the reports), the message is one a webhook cannot send (a forward), the
 * channel is not a text channel, an announcement channel or a thread of one, the bot lacks `Manage Webhooks`, or Discord refused. It throws
 * what the regular message throws, as `channel.send` did.
 *
 * A log of the events of the server (a `logs.*` channel) is not sent when the server turned `modules.logs` off, the
 * `Events` module of the dashboard. The moderation log, the reports and the honeypot are sent here too, but they are of
 * other modules, so they are sent whatever it is.
 *
 * @param channel - The channel of the log.
 * @param key - The setting that holds the channel, which tells what kind of log it is.
 * @param message - The message to send.
 */
export async function sendLogMessage(channel: LogChannel, key: string, message: MessageCreateOptions): Promise<Snowflake | null> {
	const eventLog = isEventLogKey(key);
	const target = isWebhookLogKey(key) && canSendThroughWebhook(message) ? getLogWebhookTarget(channel) : null;
	if (eventLog || target !== null) {
		const settings = await readSettings(channel.guildId);
		if (eventLog && !settings.modulesLogs) {
			container.logger.debug(`[Logs] ${key} of the guild ${channel.guildId}: not sent, the module is off`);
			return null;
		}

		// The components layout is an experiment of the logs of the events, the moderation ones stay as they are:
		if (eventLog && usesComponentsLayout(settings, channel.guildId)) message = toComponentsLog(message, settings.timeFormat);

		if (target !== null && settings.logsWebhooks && (await sendThroughLogWebhook(channel.guildId, target.channelId, message, target.threadId))) {
			container.logger.debug(`[Logs] ${key} of the guild ${channel.guildId}: sent to ${channel.id} through its webhook`);
			// The message of a webhook is not one the bot edits later:
			return null;
		}
	}

	const id = await sendWithoutRefusedMenu(channel, message);
	container.logger.debug(`[Logs] ${key} of the guild ${channel.guildId}: sent to ${channel.id} by the bot`);
	return id;
}

/**
 * Sends a message, and sends it again without the review menu of the auto-moderation logs when Discord refuses it with a
 * client error: its components are still marked unstable, and a log that is lost is worse than a log with no menu.
 */
async function sendWithoutRefusedMenu(channel: LogChannel, message: MessageCreateOptions): Promise<Snowflake> {
	try {
		return (await channel.send(message)).id;
	} catch (error) {
		if (!(error instanceof DiscordAPIError) || error.status !== 400) {
			throw error;
		}

		const plain = withoutAutomodReviewMenu(message);
		if (plain === null) {
			throw error;
		}

		container.logger.warn(
			`[Logs] ${channel.id} of the guild ${channel.guildId}: Discord refused the review menu (${error.code}), sent without it`
		);
		return (await channel.send(plain)).id;
	}
}

/**
 * Whether a setting is the channel of a log of the events of the server, which `modules.logs` turns off: the keys of
 * the `logs` table (`logsMemberAdd`, `logsMessageDelete`…), not `moderationChannel`, `reportsChannel` nor
 * `honeypotLogChannel`.
 */
export function isEventLogKey(key: string): boolean {
	return key.startsWith('logs');
}
