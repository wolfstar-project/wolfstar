import { toErrorCodeResult } from '#common';
import type { Translator } from '#lib/structures/commands/utils';
import {
	getChannelLockdownPermissions,
	isLockdownChannel,
	isLockdownThread,
	lockdowns,
	LockdownType
} from '#lib/structures/managers/LockdownManager';
import type { LockdownChannel, LockdownData } from '#lib/structures/managers/LockdownManager';
import { channelMention, roleMention } from '@discordjs/formatters';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import type { AnyThreadChannel } from '@wolfstar/plugin-gateway';
import { OverwriteType, PermissionFlagsBits, RESTJSONErrorCodes } from 'discord-api-types/v10';
import type { Snowflake } from 'discord-api-types/v10';
import { PermissionsBits } from 'wolfstar-shared';

const Root = 'commands/lockdown';

/**
 * What came of locking down, or unlocking, one channel.
 *
 * - `done`: the channel was changed.
 * - `already`: it was already as asked, and was left alone.
 * - `unmanageable`: the bot lacks `Manage Channels` or `Manage Roles` in it.
 * - `unknown`: the channel is gone, or is not one a lockdown applies to.
 * - `failed`: Discord refused for another reason, which was logged.
 */
export type LockdownChannelOutcome = 'done' | 'already' | 'unmanageable' | 'unknown' | 'failed';

/**
 * The outcome of one channel of `moderation.lockdown-channels`.
 */
export interface LockdownChannelResult {
	readonly channelId: Snowflake;
	readonly outcome: LockdownChannelOutcome;
}

/**
 * The line that tells what came of one channel, the same the command answers with for a `channel:` option.
 *
 * @param t - The function to translate with.
 * @param action - Whether the channel was being locked or unlocked.
 * @param outcome - What came of it.
 * @param channelId - The channel.
 * @param roleId - The role that was locked down in it.
 */
export function describeLockdownChannelOutcome(
	t: Translator,
	action: 'lock' | 'unlock',
	outcome: LockdownChannelOutcome,
	channelId: Snowflake,
	roleId: Snowflake
): string {
	const channel = channelMention(channelId);
	const role = roleMention(roleId);
	switch (outcome) {
		case 'done':
			return t(`${Root}:successChannel`, { channel, role });
		case 'already':
			return t(action === 'lock' ? `${Root}:channelLocked` : `${Root}:channelUnlocked`, { channel, role });
		case 'unmanageable':
			return t(`${Root}:channelUnmanageable`, { channel });
		case 'unknown':
			return t(`${Root}:channelUnknownChannel`, { channel });
		case 'failed':
			return t(action === 'lock' ? `${Root}:channelLockFailed` : `${Root}:channelUnlockFailed`, { channel });
	}
}

/**
 * The most channels the answer lists with why they could not be changed: a message holds 2000 characters, and the
 * line of a channel the bot cannot manage is over a hundred.
 */
export const MaximumListedLockdownFailures = 10;

/**
 * One answer for the channels of `moderation.lockdown-channels`: how many were changed, how many were already as
 * asked, and a line for each one that could not be changed, with why, up to {@linkcode MaximumListedLockdownFailures}
 * and then how many more there are.
 *
 * @param t - The function to translate with.
 * @param action - Whether the channels were being locked or unlocked.
 * @param roleId - The role that was locked down in them.
 * @param results - What came of each channel.
 */
export function summarizeLockdownChannels(
	t: Translator,
	action: 'lock' | 'unlock',
	roleId: Snowflake,
	results: readonly LockdownChannelResult[]
): string {
	const role = roleMention(roleId);
	const done = results.filter((result) => result.outcome === 'done').length;
	const already = results.filter((result) => result.outcome === 'already').length;
	const failures = results.filter((result) => result.outcome !== 'done' && result.outcome !== 'already');

	const lines = [t(action === 'lock' ? `${Root}:configuredLocked` : `${Root}:configuredUnlocked`, { count: done, role })];
	if (already > 0) lines.push(t(action === 'lock' ? `${Root}:configuredAlreadyLocked` : `${Root}:configuredAlreadyUnlocked`, { count: already }));
	if (failures.length > 0) {
		lines.push(t(`${Root}:configuredFailed`));
		for (const { channelId, outcome } of failures.slice(0, MaximumListedLockdownFailures)) {
			lines.push(`- ${describeLockdownChannelOutcome(t, action, outcome, channelId, roleId)}`);
		}
		const more = failures.length - MaximumListedLockdownFailures;
		if (more > 0) lines.push(t(`${Root}:configuredFailedMore`, { count: more }));
	}

	return lines.join('\n');
}

/**
 * Whether the bot has permissions in a channel, or in the parent of a thread, which has no overwrites of its own.
 *
 * @param guildId - The guild of the channel.
 * @param channel - The channel or the thread.
 * @param permissions - The permissions the bot needs.
 */
export async function canManageLockdownTarget(
	guildId: Snowflake,
	channel: LockdownChannel | AnyThreadChannel,
	permissions: bigint
): Promise<boolean> {
	const target = isLockdownThread(channel) ? await fetchLockdownParent(channel) : channel;
	// Let Discord answer when the parent is unknown:
	if (target === null) return true;

	const me = await container.gatewayClient.members.fetchMe(guildId);
	const effective = await target.permissionsFor(me);
	return (effective.bitField & permissions) === permissions;
}

async function fetchLockdownParent(thread: AnyThreadChannel): Promise<LockdownChannel | null> {
	if (!thread.parentId) return null;

	const parent = await container.gatewayClient.channels.fetch(thread.parentId).catch(() => null);
	return parent !== null && isLockdownChannel(parent) ? parent : null;
}

/**
 * What the refusal of Discord means for a channel, see {@linkcode LockdownChannelOutcome}.
 */
function getLockdownRefusalOutcome(channelId: Snowflake, code: RESTJSONErrorCodes): LockdownChannelOutcome {
	if (code === RESTJSONErrorCodes.UnknownChannel) return 'unknown';
	if (code === RESTJSONErrorCodes.MissingPermissions || code === RESTJSONErrorCodes.MissingAccess) return 'unmanageable';

	container.logger.error(`[Lockdown] Discord answered ${code} while changing ${channelId}`);
	return 'failed';
}

/**
 * Locks a channel down for a role: denies it the permissions of {@linkcode getChannelLockdownPermissions}.
 *
 * @remarks What the lockdown changes is remembered, and its release scheduled, before the channel is changed: if either
 * fails, nobody is locked out without a way back.
 *
 * @param userId - Who locks it down, a moderator or the bot.
 * @param channel - The channel.
 * @param roleId - The role.
 * @param reason - The reason for the audit log.
 * @param duration - How long the lockdown lasts in milliseconds, `null` until it is released.
 */
export async function lockLockdownChannel(
	userId: Snowflake,
	channel: LockdownChannel,
	roleId: Snowflake,
	reason: string,
	duration: number | null
): Promise<LockdownChannelOutcome> {
	const permissionsApplied = getChannelLockdownPermissions(channel.type);

	// Locked means none of the permissions is left in the channel:
	const effective = await channel.permissionsFor(roleId);
	if ((effective.bitField & permissionsApplied) === 0n) return 'already';
	if (!(await canManageLockdownTarget(channel.guildId, channel, PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles))) {
		return 'unmanageable';
	}

	const existing = channel.permissionOverwrites.resolve(roleId);
	const data: LockdownData = {
		type: LockdownType.Channel,
		guildId: channel.guildId,
		userId,
		channelId: channel.id,
		roleId,
		permissionsApplied,
		permissionsOriginalAllow: (existing?.allow.bitField ?? 0n) & permissionsApplied,
		permissionsOriginalDeny: (existing?.deny.bitField ?? 0n) & permissionsApplied
	};
	await lockdowns.add(data, duration);

	const deny = Object.fromEntries(PermissionsBits.toArray(permissionsApplied).map((name) => [name, false]));
	const result = await toErrorCodeResult(channel.permissionOverwrites.edit(roleId, deny, { type: OverwriteType.Role, reason }));
	if (result.isErr()) {
		await lockdowns.remove(data);
		return getLockdownRefusalOutcome(channel.id, result.unwrapErr());
	}

	return 'done';
}

/**
 * Unlocks a channel for a role: gives back what the lockdown took, or, without one remembered, the permissions a
 * lockdown takes.
 *
 * @param userId - Who unlocks it.
 * @param channel - The channel.
 * @param roleId - The role.
 * @param reason - The reason for the audit log.
 */
export async function unlockLockdownChannel(
	userId: Snowflake,
	channel: LockdownChannel,
	roleId: Snowflake,
	reason: string
): Promise<LockdownChannelOutcome> {
	const permissionsApplied = getChannelLockdownPermissions(channel.type);

	const effective = await channel.permissionsFor(roleId);
	if ((effective.bitField & permissionsApplied) === permissionsApplied) return 'already';
	if (!(await canManageLockdownTarget(channel.guildId, channel, PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles))) {
		return 'unmanageable';
	}

	// Without what the lockdown changed, reset the permissions that were applied to the default state:
	const data: LockdownData = (await lockdowns.get({ type: LockdownType.Channel, channelId: channel.id, roleId })) ?? {
		type: LockdownType.Channel,
		guildId: channel.guildId,
		userId,
		channelId: channel.id,
		roleId,
		permissionsApplied,
		permissionsOriginalAllow: 0n,
		permissionsOriginalDeny: 0n
	};
	const result = await toErrorCodeResult(lockdowns.release(data, reason));
	if (result.isErr()) return getLockdownRefusalOutcome(channel.id, result.unwrapErr());

	return 'done';
}

/**
 * Locks down, or unlocks, channels for a role, one after the other.
 *
 * @remarks A channel that fails, whatever the reason, does not stop the others: Discord may refuse one, or not answer,
 * and the release job of one may not be written. A channel that is gone is unknown; one that could not be read is a
 * failure, since it may well be there.
 *
 * @param channelIds - The channels, as `moderation.lockdown-channels` lists them.
 * @param options - Who does it, for which role, why, and for how long when locking.
 * @returns What came of each channel, in the order of `channelIds`.
 */
export async function changeLockdownChannels(
	channelIds: readonly Snowflake[],
	options: {
		readonly userId: Snowflake;
		readonly roleId: Snowflake;
		readonly reason: string;
		readonly action: 'lock' | 'unlock';
		readonly duration: number | null;
	}
): Promise<LockdownChannelResult[]> {
	const { userId, roleId, reason, action, duration } = options;
	const results: LockdownChannelResult[] = [];
	for (const channelId of channelIds) {
		try {
			const channel = await container.gatewayClient.channels.fetch(channelId);
			const outcome: LockdownChannelOutcome = !isLockdownChannel(channel)
				? 'unknown'
				: action === 'lock'
					? await lockLockdownChannel(userId, channel, roleId, reason, duration)
					: await unlockLockdownChannel(userId, channel, roleId, reason);
			results.push({ channelId, outcome });
		} catch (error) {
			const code = error instanceof DiscordAPIError ? error.code : null;
			if (code !== RESTJSONErrorCodes.UnknownChannel) container.logger.error(`[Lockdown] Could not ${action} ${channelId}:`, error);
			results.push({ channelId, outcome: code === RESTJSONErrorCodes.UnknownChannel ? 'unknown' : 'failed' });
		}
	}

	return results;
}
