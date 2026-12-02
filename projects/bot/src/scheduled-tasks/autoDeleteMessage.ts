import { resolveOnErrorCodes } from '#common';
import { deleteMarkedMessage } from '#lib/moderation/logs/ownDeletes';
import { readSettings } from '#lib/database';
import { ScheduledTask } from '@wolfstar/plugin-scheduled-tasks';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';

export interface AutoDeleteMessagePayload {
	/**
	 * The guild of the channel, which the jobs made before `modules.autodelete` existed do not have.
	 */
	guildId?: string;
	channelId: string;
	messageId: string;
}

/**
 * The errors that mean there is nothing left to delete, or that the bot can no longer do it.
 */
const IgnoredCodes = [
	RESTJSONErrorCodes.UnknownMessage,
	RESTJSONErrorCodes.UnknownChannel,
	RESTJSONErrorCodes.MissingAccess,
	RESTJSONErrorCodes.MissingPermissions
] as const;

/**
 * Deletes a message of a channel whose messages are deleted after a delay, see the `messageCreateAutoDelete` listener.
 * A message that was pinned in the meantime is kept, and so is every message while `modules.autodelete` is off.
 */
export class UserTask extends ScheduledTask<'autoDeleteMessage'> {
	public override async run({ guildId, channelId, messageId }: AutoDeleteMessagePayload) {
		const { logger } = this.container;
		if (guildId !== undefined && !(await readSettings(guildId)).modulesAutodelete) {
			logger.debug(`[AutoDelete] The message ${messageId} of ${channelId} stays: the module is off`);
			return null;
		}

		const { api } = this.container.gatewayClient;

		const message = await resolveOnErrorCodes(api.channels.getMessage(channelId, messageId), ...IgnoredCodes);
		if (message === null || message.pinned) {
			logger.debug(`[AutoDelete] The message ${messageId} of ${channelId} stays: ${message === null ? 'it is gone' : 'it is pinned'}`);
			return null;
		}

		logger.debug(`[AutoDelete] The message ${messageId} of ${channelId} is deleted`);
		await resolveOnErrorCodes(deleteMarkedMessage(channelId, messageId, { kind: 'autodelete' }, 'Auto delete'), ...IgnoredCodes);
		return null;
	}
}

declare module '@wolfstar/plugin-scheduled-tasks' {
	interface ScheduledTasks {
		autoDeleteMessage: AutoDeleteMessagePayload;
	}
}
