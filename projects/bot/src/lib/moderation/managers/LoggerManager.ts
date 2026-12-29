import { writeSettings } from '#lib/database';
import { type GuildSettingsOfType } from 'wolfstar-database';
import { sendLogMessage } from '#lib/moderation/logs/send';
import {
	BanLoggerTypeManager,
	KickLoggerTypeManager,
	NicknameLoggerTypeManager,
	PruneLoggerTypeManager,
	RoleUpdateLoggerTypeManager,
	TimeoutLoggerTypeManager,
	UnbanLoggerTypeManager
} from '#lib/moderation/managers/loggers';
import { getMissingPermissionBits } from '#lib/guild-errors/entries';
import { recordLogFailure, recordMissingLogPermissions } from '#lib/guild-errors/permissions';
import { toErrorCodeResult } from '#common';
// Not the barrel: it loads `guild.ts`, which loads the managers, this file included.
import { getCodeStyle, getLogPrefix } from '#utils/functions/pieces';
import { EmbedBuilder } from '@discordjs/builders';
import { isThreadChannel } from '@wolfstar/http-framework-utilities/gateway';
import { isFunction, isNullish, isNullishOrEmpty, type Awaitable, type Nullish } from '@sapphire/utilities';
import { container } from '@wolfstar/http-framework';
import {
	computePermissionsIn,
	type AnyChannel,
	type DMChannel,
	type Guild,
	type GroupDMChannel,
	type MessageCreateOptions
} from '@wolfstar/plugin-gateway';
import { PermissionFlagsBits, RESTJSONErrorCodes, type Snowflake } from 'discord-api-types/v10';

/**
 * A text-based channel of a guild, where the logger can send messages to.
 */
export type GuildTextBasedChannel = Exclude<Extract<AnyChannel, { send: unknown }>, DMChannel | GroupDMChannel>;

export class LoggerManager {
	public readonly ban = new BanLoggerTypeManager(this);
	public readonly kick = new KickLoggerTypeManager(this);
	public readonly nickname = new NicknameLoggerTypeManager(this);
	public readonly prune = new PruneLoggerTypeManager(this);
	public readonly roleUpdate = new RoleUpdateLoggerTypeManager(this);
	public readonly timeout = new TimeoutLoggerTypeManager(this);
	public readonly unban = new UnbanLoggerTypeManager(this);
	public readonly guild: Guild;

	public constructor(guild: Guild) {
		this.guild = guild;
	}

	/**
	 * Whether or not the bot can view audit logs.
	 *
	 * @remarks
	 *
	 * The permissions of the bot's member are read through the gateway cache,
	 * which is asynchronous, therefore this is a method instead of a getter.
	 */
	public async canViewAuditLogs() {
		const me = await container.gatewayClient.members.fetchMe(this.guild.id);
		const permissions = await me.permissions;
		return permissions.has(PermissionFlagsBits.ViewAuditLog);
	}

	/**
	 * Send a message to the specified channel.
	 * @param options The options to send the message.
	 * @returns Whether the message was sent.
	 */
	public async send(options: LoggerManagerSendOptions): Promise<boolean> {
		if (isNullish(options.channelId) || !this.#resolveSendCondition(options.condition)) {
			container.logger.debug(`[Logs] ${options.key} of the guild ${this.guild.id}: not sent, no channel is set or its condition is false`);
			options.onAbort?.();
			return false;
		}

		const result = await toErrorCodeResult(container.gatewayClient.channels.fetch(options.channelId));
		return result.match({
			ok: (channel) => this.#sendChannelOk(options, channel),
			err: (code) => this.#sendChannelErr(options, code)
		});
	}

	async #sendChannelOk(options: LoggerManagerSendOptions, channel: AnyChannel | null) {
		// Unsupported channel type, or a channel from another guild, should never happen:
		if (isNullish(channel) || !this.#isGuildTextBasedChannel(channel)) {
			container.logger.debug(
				`[Logs] ${options.key} of the guild ${this.guild.id}: not sent, ${options.channelId} is not a channel a log can go to`
			);
			options.onAbort?.();
			return false;
		}

		const rawOptions = await options.makeMessage(channel);
		if (rawOptions === null) {
			container.logger.debug(`[Logs] ${options.key} of the guild ${this.guild.id}: nothing to send`);
			return false;
		}

		const messageOptions = this.#resolveMessageOptions(rawOptions);

		// A thread is sent to with its own permission, a text channel's Send Messages is not enough there:
		const sendPermission = isThreadChannel(channel) ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages;
		let requiredPermissions = sendPermission | PermissionFlagsBits.ViewChannel;
		if (!isNullishOrEmpty(messageOptions.embeds)) requiredPermissions |= PermissionFlagsBits.EmbedLinks;
		if (!isNullishOrEmpty(messageOptions.files)) requiredPermissions |= PermissionFlagsBits.AttachFiles;

		const me = await container.gatewayClient.members.fetchMe(this.guild.id);
		const missing = getMissingPermissionBits((await computePermissionsIn(channel, me)).bitField, requiredPermissions);
		if (missing !== 0n) {
			container.logger.debug(`[Logs] ${options.key} of the guild ${this.guild.id}: not sent, the bot lacks a permission in ${channel.id}`);
			await recordMissingLogPermissions(this.guild.id, options.key, channel.id, missing);
			return false;
		}

		const result = await toErrorCodeResult(sendLogMessage(channel, options.key, messageOptions));
		if (result.isOk()) {
			const messageId = result.unwrap();
			// The log is sent whatever the callback does, so its failure never reads as a log that was not sent:
			if (messageId !== null && options.onSent) {
				await Promise.resolve(options.onSent(channel.id, messageId)).catch((error: unknown) =>
					container.logger.error(`[Logs] ${options.key} of the guild ${this.guild.id}: sent, but its callback failed:`, error)
				);
			}
			return true;
		}

		const code = result.unwrapErr();
		this.#logError(code, channel.id, 'Failed to send message in');
		await recordLogFailure(this.guild.id, options.key, channel.id, code);
		return false;
	}

	async #sendChannelErr(options: LoggerManagerSendOptions, code: RESTJSONErrorCodes) {
		options.onAbort?.();

		// If the channel was not found, clear the settings:
		if (code === RESTJSONErrorCodes.UnknownChannel) {
			await writeSettings(this.guild, { [options.key]: null });
		} else {
			this.#logError(code, options.channelId!, 'Failed to fetch channel');
		}

		// The administrators are told the log stopped, the setting cleared included:
		await recordLogFailure(this.guild.id, options.key, options.channelId!, code);
		return false;
	}

	#isGuildTextBasedChannel(channel: AnyChannel): channel is GuildTextBasedChannel {
		return 'send' in channel && 'guildId' in channel && channel.guildId === this.guild.id;
	}

	#resolveSendCondition(condition: boolean | (() => boolean) | Nullish) {
		if (isNullish(condition)) return true;
		if (isFunction(condition)) return condition();
		return condition;
	}

	#resolveMessageOptions(options: NonNullable<LoggerManagerSendMessageOptions>): MessageCreateOptions {
		if (Array.isArray(options)) return { embeds: options };
		if (options instanceof EmbedBuilder) return { embeds: [options] };
		return options;
	}

	#logError(code: RESTJSONErrorCodes, channelId: Snowflake, content: string) {
		container.logger.error(`${LogPrefix} ${getCodeStyle(code)} ${content} ${channelId}`);
	}
}

export interface LoggerManagerSendOptions {
	/**
	 * The settings key to reset if the channel is not found.
	 */
	key: GuildSettingsOfType<string | Nullish>;
	/**
	 * The channel ID to send the message to, if any.
	 */
	channelId: string | Nullish;
	/**
	 * The condition to check before sending the message, if any.
	 */
	condition?: boolean | (() => boolean);
	/**
	 * Makes the options for the message to send.
	 * @returns The message options to send.
	 */
	makeMessage: (channel: GuildTextBasedChannel) => Awaitable<LoggerManagerSendMessageOptions>;
	/**
	 * The function to call when the log operation was aborted before calling
	 * {@linkcode makeMessage}.
	 */
	onAbort?: () => void;
	/**
	 * The function to call with the message once the bot sent it, which a log sent through a webhook is not. An error it
	 * throws is logged, and the log still counts as sent.
	 */
	onSent?: (channelId: Snowflake, messageId: Snowflake) => Awaitable<void>;
}

export type LoggerManagerSendMessageOptions = MessageCreateOptions | EmbedBuilder | EmbedBuilder[] | null;

const LogPrefix = getLogPrefix('LoggerManager');
