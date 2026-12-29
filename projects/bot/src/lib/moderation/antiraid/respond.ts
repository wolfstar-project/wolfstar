import { readSettings } from '#lib/database';
import { getAntiRaidMode } from '#lib/moderation/antiraid/mode';
import type { AntiRaidMode } from '#lib/moderation/antiraid/mode';
import {
	countAntiRaidChannelOutcomes,
	getAntiRaidIncidentActionsChange,
	getAntiRaidIncidentActionsRestore,
	getAntiRaidSlowmodeChange,
	getAntiRaidStepBlock,
	getAntiRaidVerificationChange,
	getEnabledAntiRaidSteps,
	hasAntiRaidResponseChanges,
	mergeAntiRaidResponseStates,
	shouldRestoreAntiRaidChange,
	takesAntiRaidSlowmode
} from '#lib/moderation/antiraid/response';
import type {
	AntiRaidBotPermissions,
	AntiRaidChange,
	AntiRaidIncidentActions,
	AntiRaidResponseReport,
	AntiRaidResponseState,
	AntiRaidResponseStep,
	AntiRaidStepOutcome,
	AntiRaidStepResult
} from '#lib/moderation/antiraid/response';
import { saveAntiRaidResponseState, takeAntiRaidResponseState } from '#lib/moderation/antiraid/saved';
import { changeLockdownChannels } from '#lib/moderation/lockdownChannels';
import { isIgnorableReleaseError, lockdowns, LockdownType } from '#lib/structures/managers/LockdownManager';
import { container } from '@wolfstar/http-framework';
import { PermissionFlagsBits } from 'discord-api-types/v10';
import type { APIGuild, GuildVerificationLevel, Snowflake } from 'discord-api-types/v10';
import type { AntiRaidSettings } from 'wolfstar-database';

/**
 * The reason the audit log of the server shows for what raid mode changes.
 */
const AuditReason = 'Anti-Raid: raid mode';

/**
 * Reads the permissions of the server the steps need, as the bot has them.
 *
 * @param guildId - The guild.
 */
async function readAntiRaidBotPermissions(guildId: Snowflake): Promise<AntiRaidBotPermissions> {
	const me = await container.gatewayClient.members.fetchMe(guildId);
	const permissions = await me.fetchPermissions();
	return {
		manageGuild: permissions.has(PermissionFlagsBits.ManageGuild),
		manageChannels: permissions.has(PermissionFlagsBits.ManageChannels),
		manageRoles: permissions.has(PermissionFlagsBits.ManageRoles)
	};
}

function readIncidentActions(guild: APIGuild): AntiRaidIncidentActions {
	return { invites: guild.incidents_data?.invites_disabled_until ?? null, dms: guild.incidents_data?.dms_disabled_until ?? null };
}

/**
 * Runs a step, so one that throws is a failure of its own and never stops the others.
 */
async function runStep(
	guildId: Snowflake,
	step: AntiRaidResponseStep,
	phase: string,
	run: () => Promise<AntiRaidStepOutcome>
): Promise<AntiRaidStepResult> {
	try {
		const outcome = await run();
		container.logger.debug(`[AntiRaid] ${guildId}: ${phase} ${step} = ${describeOutcome(outcome)}`);
		return { step, outcome };
	} catch (error) {
		container.logger.error(`[AntiRaid] ${guildId}: ${phase} ${step} failed:`, error);
		return { step, outcome: { kind: 'Failed' } };
	}
}

function describeOutcome(outcome: AntiRaidStepOutcome): string {
	switch (outcome.kind) {
		case 'Blocked':
			return outcome.block.kind === 'NoChannels' ? 'NoChannels' : `Missing${outcome.block.permission}`;
		case 'Channels':
			return `done=${outcome.done} already=${outcome.already} failed=${outcome.failed}`;
		default:
			return outcome.kind;
	}
}

/**
 * What reading the server before the steps gave: the guild from the API, and the slowmode of each channel.
 */
interface ResponseContext {
	readonly guild: APIGuild | null;
	readonly slowmodes: ReadonlyArray<AntiRaidChange<number> & { readonly channelId: Snowflake }>;
	/** The channels whose slowmode could not be read, which count as failed. */
	readonly unreadSlowmodes: number;
}

async function readSlowmodeChanges(guildId: Snowflake, channelIds: ReadonlyArray<Snowflake>, slowmode: number) {
	const slowmodes: Array<AntiRaidChange<number> & { readonly channelId: Snowflake }> = [];
	let unread = 0;
	for (const channelId of channelIds) {
		try {
			const channel = await container.gatewayClient.api.channels.get(channelId);
			if (!takesAntiRaidSlowmode(channel.type)) {
				continue;
			}

			const current = 'rate_limit_per_user' in channel ? (channel.rate_limit_per_user ?? 0) : 0;
			const change = getAntiRaidSlowmodeChange(current, slowmode);
			if (change !== null) {
				slowmodes.push({ ...change, channelId });
			}
		} catch (error) {
			container.logger.error(`[AntiRaid] ${guildId}: could not read the slowmode of ${channelId}:`, error);
			unread++;
		}
	}
	return { slowmodes, unread };
}

/**
 * Changes the server when its raid mode starts: every step that is on, one after the other, a step that fails never
 * stopping the others.
 *
 * @remarks What each step changes is kept first ({@linkcode saveAntiRaidResponseState}), so the end gives it back
 * whatever happens meanwhile, and only what is still as raid mode set it is given back. The lockdowns are temporary
 * ones of the `LockdownManager`, which releases them when raid mode ends even if its end does not run.
 *
 * @param guildId - The guild.
 * @param mode - The raid mode that started.
 * @param settings - The settings of the Anti-Raid.
 * @param now - The time, in milliseconds.
 * @returns What came of each step, and what was kept to give back (`null` when no step is on).
 */
export async function applyAntiRaidResponse(
	guildId: Snowflake,
	mode: AntiRaidMode,
	settings: AntiRaidSettings,
	now = Date.now()
): Promise<{ readonly report: AntiRaidResponseReport; readonly state: AntiRaidResponseState | null }> {
	const steps = getEnabledAntiRaidSteps(settings);
	if (steps.length === 0) {
		return { report: [], state: null };
	}

	let permissions: AntiRaidBotPermissions;
	try {
		permissions = await readAntiRaidBotPermissions(guildId);
	} catch (error) {
		container.logger.error(`[AntiRaid] ${guildId}: could not read the permissions of the bot:`, error);
		return { report: steps.map((step) => ({ step, outcome: { kind: 'Failed' } })), state: null };
	}

	const needsChannels = steps.includes('Lockdown') || steps.includes('Slowmode');
	const channelIds = needsChannels ? (await readSettings(guildId)).moderationLockdownChannels : [];
	const runnable = new Set(steps.filter((step) => getAntiRaidStepBlock(step, permissions, channelIds.length) === null));

	const context: ResponseContext = await (async () => {
		let guild: APIGuild | null = null;
		if (runnable.has('NativeBlock') || runnable.has('Verification')) {
			try {
				guild = await container.gatewayClient.api.guilds.get(guildId);
			} catch (error) {
				container.logger.error(`[AntiRaid] ${guildId}: could not read the server:`, error);
			}
		}
		const { slowmodes, unread } = runnable.has('Slowmode')
			? await readSlowmodeChanges(guildId, channelIds, settings.antiRaidSlowmode)
			: { slowmodes: [], unread: 0 };
		return { guild, slowmodes, unreadSlowmodes: unread };
	})();

	const state: AntiRaidResponseState = {
		startedAt: mode.startedAt,
		nativeBlock:
			runnable.has('NativeBlock') && context.guild
				? getAntiRaidIncidentActionsChange(readIncidentActions(context.guild), mode.endsAt, now)
				: null,
		verification: runnable.has('Verification') && context.guild ? getAntiRaidVerificationChange(context.guild.verification_level) : null,
		lockdownChannels: runnable.has('Lockdown') ? channelIds : [],
		slowmodes: context.slowmodes
	};
	// What an older raid mode could not give back is kept with this one, or the write below would lose it:
	const leftover = await takeAntiRaidResponseState(guildId);
	const saved = leftover.kind === 'Taken' ? mergeAntiRaidResponseStates(leftover.state, state) : state;
	if (hasAntiRaidResponseChanges(saved)) {
		await saveAntiRaidResponseState(guildId, saved, mode.endsAt, now);
	}

	const report: Array<AntiRaidStepResult> = [];
	for (const step of steps) {
		const block = getAntiRaidStepBlock(step, permissions, channelIds.length);
		if (block !== null) {
			container.logger.debug(`[AntiRaid] ${guildId}: start ${step} = ${describeOutcome({ kind: 'Blocked', block })}`);
			report.push({ step, outcome: { kind: 'Blocked', block } });
			continue;
		}

		report.push(await runStep(guildId, step, 'start', () => startStep(guildId, step, mode, state, context, now)));
	}

	return { report, state: hasAntiRaidResponseChanges(saved) ? saved : null };
}

async function startStep(
	guildId: Snowflake,
	step: AntiRaidResponseStep,
	mode: AntiRaidMode,
	state: AntiRaidResponseState,
	context: ResponseContext,
	now: number
): Promise<AntiRaidStepOutcome> {
	const { api } = container.gatewayClient;
	switch (step) {
		case 'NativeBlock': {
			if (context.guild === null) {
				return { kind: 'Failed' };
			}
			if (state.nativeBlock === null) {
				return { kind: 'Already' };
			}
			await api.guilds.editIncidentActions(guildId, {
				invites_disabled_until: state.nativeBlock.applied.invites,
				dms_disabled_until: state.nativeBlock.applied.dms
			});
			return { kind: 'Done' };
		}
		case 'Verification': {
			if (context.guild === null) {
				return { kind: 'Failed' };
			}
			if (state.verification === null) {
				return { kind: 'Already' };
			}
			await api.guilds.edit(guildId, { verification_level: state.verification.applied }, { reason: AuditReason });
			return { kind: 'Done' };
		}
		case 'Lockdown': {
			const results = await changeLockdownChannels(state.lockdownChannels, {
				userId: process.env.CLIENT_ID,
				roleId: guildId,
				reason: AuditReason,
				action: 'lock',
				duration: Math.max(1, mode.endsAt - now)
			});
			return countAntiRaidChannelOutcomes(
				results.map(({ outcome }) => (outcome === 'done' ? 'done' : outcome === 'already' ? 'already' : 'failed'))
			);
		}
		case 'Slowmode': {
			const outcomes: Array<'done' | 'failed'> = Array.from({ length: context.unreadSlowmodes }, () => 'failed' as const);
			for (const { channelId, applied } of state.slowmodes) {
				try {
					await api.channels.edit(channelId, { rate_limit_per_user: applied }, { reason: AuditReason });
					outcomes.push('done');
				} catch (error) {
					container.logger.error(`[AntiRaid] ${guildId}: could not set the slowmode of ${channelId}:`, error);
					outcomes.push('failed');
				}
			}
			const outcome = countAntiRaidChannelOutcomes(outcomes);
			return outcome.kind === 'Channels' && outcome.done === 0 && outcome.failed === 0 ? { kind: 'Already' } : outcome;
		}
	}
}

/**
 * Gives back what raid mode changed in a server when it ends: what is still as raid mode set it, so a change a
 * moderator made meanwhile is kept. What could not be given back is kept again, for `/antiraid end`.
 *
 * @param guildId - The guild.
 * @param startedAt - When the raid mode that ends started, `undefined` for any.
 * @param verification - The change of the verification level the job of the end carries, when the state is lost.
 * @param now - The time, in milliseconds.
 * @returns What came of each step that changed something.
 */
export async function restoreAntiRaidResponse(
	guildId: Snowflake,
	startedAt: number | undefined,
	verification: AntiRaidChange<GuildVerificationLevel> | null = null,
	now = Date.now()
): Promise<AntiRaidResponseReport> {
	const state = await resolveRestoredState(guildId, startedAt, verification, now);
	if (state === null) {
		return [];
	}

	const report: Array<AntiRaidStepResult> = [];
	// What could not be given back, kept again for `/antiraid end`:
	let leftNativeBlock: AntiRaidResponseState['nativeBlock'] = null;
	let leftVerification: AntiRaidResponseState['verification'] = null;
	let leftLockdownChannels: AntiRaidResponseState['lockdownChannels'] = [];
	let leftSlowmodes: AntiRaidResponseState['slowmodes'] = [];
	const { api } = container.gatewayClient;

	let guild: APIGuild | null = null;
	if (state.nativeBlock !== null || state.verification !== null) {
		try {
			guild = await api.guilds.get(guildId);
		} catch (error) {
			container.logger.error(`[AntiRaid] ${guildId}: could not read the server:`, error);
		}
	}

	if (state.nativeBlock !== null) {
		const change = state.nativeBlock;
		const result = await runStep(guildId, 'NativeBlock', 'end', async () => {
			if (guild === null) {
				return { kind: 'Failed' };
			}
			const body = getAntiRaidIncidentActionsRestore(change, readIncidentActions(guild), now);
			if (body === null) {
				return { kind: 'Already' };
			}
			await api.guilds.editIncidentActions(guildId, body);
			return { kind: 'Done' };
		});
		if (result.outcome.kind === 'Failed') {
			leftNativeBlock = change;
		}
		report.push(result);
	}

	if (state.verification !== null) {
		const change = state.verification;
		const result = await runStep(guildId, 'Verification', 'end', async () => {
			if (guild === null) {
				return { kind: 'Failed' };
			}
			if (!shouldRestoreAntiRaidChange(change, guild.verification_level)) {
				return { kind: 'Already' };
			}
			await api.guilds.edit(guildId, { verification_level: change.previous }, { reason: AuditReason });
			return { kind: 'Done' };
		});
		if (result.outcome.kind === 'Failed') {
			leftVerification = change;
		}
		report.push(result);
	}

	if (state.lockdownChannels.length > 0) {
		const failed: Array<Snowflake> = [];
		const result = await runStep(guildId, 'Lockdown', 'end', async () => {
			const outcomes: Array<'done' | 'already' | 'failed'> = [];
			for (const channelId of state.lockdownChannels) {
				const outcome = await releaseAntiRaidLockdown(guildId, channelId);
				if (outcome === 'failed') {
					failed.push(channelId);
				}
				outcomes.push(outcome);
			}
			return countAntiRaidChannelOutcomes(outcomes);
		});
		leftLockdownChannels = result.outcome.kind === 'Failed' ? state.lockdownChannels : failed;
		report.push(result);
	}

	if (state.slowmodes.length > 0) {
		const failed: Array<AntiRaidResponseState['slowmodes'][number]> = [];
		const result = await runStep(guildId, 'Slowmode', 'end', async () => {
			const outcomes: Array<'done' | 'already' | 'failed'> = [];
			for (const change of state.slowmodes) {
				try {
					const channel = await api.channels.get(change.channelId);
					const current = 'rate_limit_per_user' in channel ? (channel.rate_limit_per_user ?? 0) : 0;
					if (!shouldRestoreAntiRaidChange(change, current)) {
						outcomes.push('already');
						continue;
					}
					await api.channels.edit(change.channelId, { rate_limit_per_user: change.previous }, { reason: AuditReason });
					outcomes.push('done');
				} catch (error) {
					container.logger.error(`[AntiRaid] ${guildId}: could not give back the slowmode of ${change.channelId}:`, error);
					failed.push(change);
					outcomes.push('failed');
				}
			}
			return countAntiRaidChannelOutcomes(outcomes);
		});
		leftSlowmodes = result.outcome.kind === 'Failed' ? state.slowmodes : failed;
		report.push(result);
	}

	const left: AntiRaidResponseState = {
		startedAt: state.startedAt,
		nativeBlock: leftNativeBlock,
		verification: leftVerification,
		lockdownChannels: leftLockdownChannels,
		slowmodes: leftSlowmodes
	};
	if (hasAntiRaidResponseChanges(left)) {
		container.logger.debug(`[AntiRaid] ${guildId}: keeping what could not be given back for /antiraid end`);
		await saveAntiRaidResponseState(guildId, left, now, now);
	}

	return report;
}

/**
 * What the end of a raid mode gives back: its saved state, or the change of the level its job carries when the state is
 * lost. The level of the job is never used while the state, or the raid mode, is of a newer raid mode, which raised the
 * level again or kept it raised: lowering it then would open the server in the middle of a raid.
 */
async function resolveRestoredState(
	guildId: Snowflake,
	startedAt: number | undefined,
	verification: AntiRaidChange<GuildVerificationLevel> | null,
	now: number
): Promise<AntiRaidResponseState | null> {
	const found = await takeAntiRaidResponseState(guildId, startedAt);
	if (found.kind === 'Taken') {
		return found.state;
	}
	if (found.kind === 'OtherMode' || verification === null || startedAt === undefined) {
		return null;
	}

	const active = await getAntiRaidMode(guildId, now);
	if (active !== null && active.startedAt !== startedAt) {
		container.logger.debug(`[AntiRaid] ${guildId}: the end of ${startedAt} leaves the level to the raid mode of ${active.startedAt}`);
		return null;
	}
	return { startedAt, nativeBlock: null, verification, lockdownChannels: [], slowmodes: [] };
}

/**
 * Releases the lockdown raid mode started in a channel. A lockdown that is gone (released by hand, or by its own job)
 * or that a moderator started since is left alone.
 */
async function releaseAntiRaidLockdown(guildId: Snowflake, channelId: Snowflake): Promise<'done' | 'already' | 'failed'> {
	try {
		const data = await lockdowns.get({ type: LockdownType.Channel, channelId, roleId: guildId });
		if (data === null || data.userId !== process.env.CLIENT_ID) {
			return 'already';
		}

		try {
			await lockdowns.release(data, AuditReason);
		} catch (error) {
			if (!isIgnorableReleaseError(error)) {
				throw error;
			}
			// What the lockdown was applied to is gone, so there is nothing left to release:
			await lockdowns.remove(data);
		}
		return 'done';
	} catch (error) {
		container.logger.error(`[AntiRaid] ${guildId}: could not release the lockdown of ${channelId}:`, error);
		return 'failed';
	}
}
