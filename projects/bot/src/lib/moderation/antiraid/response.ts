import { ChannelType, GuildVerificationLevel } from 'discord-api-types/v10';
import type { RESTPutAPIGuildIncidentActionsJSONBody, Snowflake } from 'discord-api-types/v10';
import type { AntiRaidSettings } from 'wolfstar-database';

/**
 * What raid mode does to the server itself, besides holding the members who join, each behind its own switch:
 *
 * - `NativeBlock`: pauses the invites and the direct messages of the server with the incident actions of Discord.
 * - `Verification`: raises the verification level of the server.
 * - `Lockdown`: locks down the channels of `moderation.lockdown-channels` for `@everyone`.
 * - `Slowmode`: sets `anti-raid.slowmode` seconds of slowmode in the same channels.
 *
 * They run in this order: the pause first, since it stops the joins.
 */
export type AntiRaidResponseStep = 'NativeBlock' | 'Verification' | 'Lockdown' | 'Slowmode';

const Steps: ReadonlyArray<AntiRaidResponseStep> = ['NativeBlock', 'Verification', 'Lockdown', 'Slowmode'];

/**
 * The permissions of the server the steps need, as the bot has them.
 */
export interface AntiRaidBotPermissions {
	readonly manageGuild: boolean;
	readonly manageChannels: boolean;
	readonly manageRoles: boolean;
}

/**
 * The name of a permission, as `permissions.json` translates it.
 */
type AntiRaidPermissionName = 'ManageGuild' | 'ManageChannels' | 'ManageRoles';

/**
 * Why a step cannot run: a permission the bot lacks, or no channel to run it in.
 */
export type AntiRaidStepBlock = { readonly kind: 'MissingPermission'; readonly permission: AntiRaidPermissionName } | { readonly kind: 'NoChannels' };

/**
 * What came of a step, when the raid mode started or ended.
 *
 * - `Done`: the server was changed, or given back what it had.
 * - `Already`: there was nothing to change: the server already was as asked, or somebody changed it since.
 * - `Blocked`: the step could not run, see {@linkcode AntiRaidStepBlock}.
 * - `Channels`: how many channels were changed, were already as asked and could not be changed.
 * - `Failed`: Discord refused, or did not answer, which was logged.
 */
export type AntiRaidStepOutcome =
	| { readonly kind: 'Done' }
	| { readonly kind: 'Already' }
	| { readonly kind: 'Blocked'; readonly block: AntiRaidStepBlock }
	| { readonly kind: 'Channels'; readonly done: number; readonly already: number; readonly failed: number }
	| { readonly kind: 'Failed' };

export interface AntiRaidStepResult {
	readonly step: AntiRaidResponseStep;
	readonly outcome: AntiRaidStepOutcome;
}

/**
 * What came of every step that is on, in the order they ran.
 */
export type AntiRaidResponseReport = ReadonlyArray<AntiRaidStepResult>;

type ResponseSettings = Pick<AntiRaidSettings, 'antiRaidNativeBlock' | 'antiRaidRaiseVerification' | 'antiRaidLockdown' | 'antiRaidSlowmode'>;

/**
 * The steps the settings turn on, in the order they run. A slowmode of `0` is off.
 */
export function getEnabledAntiRaidSteps(settings: ResponseSettings): Array<AntiRaidResponseStep> {
	const enabled: Record<AntiRaidResponseStep, boolean> = {
		NativeBlock: settings.antiRaidNativeBlock,
		Verification: settings.antiRaidRaiseVerification,
		Lockdown: settings.antiRaidLockdown,
		Slowmode: settings.antiRaidSlowmode > 0
	};
	return Steps.filter((step) => enabled[step]);
}

/**
 * Why a step cannot run, before it is tried.
 *
 * @param step - The step.
 * @param permissions - The permissions of the server the bot has.
 * @param channels - How many channels `moderation.lockdown-channels` lists.
 * @returns The block, `null` when the step can run.
 */
export function getAntiRaidStepBlock(step: AntiRaidResponseStep, permissions: AntiRaidBotPermissions, channels: number): AntiRaidStepBlock | null {
	const missing = (permission: AntiRaidPermissionName): AntiRaidStepBlock => ({ kind: 'MissingPermission', permission });
	switch (step) {
		case 'NativeBlock':
		case 'Verification':
			return permissions.manageGuild ? null : missing('ManageGuild');
		case 'Lockdown':
			if (channels === 0) {
				return { kind: 'NoChannels' };
			}
			if (!permissions.manageChannels) {
				return missing('ManageChannels');
			}
			return permissions.manageRoles ? null : missing('ManageRoles');
		case 'Slowmode':
			if (channels === 0) {
				return { kind: 'NoChannels' };
			}
			return permissions.manageChannels ? null : missing('ManageChannels');
	}
}

/**
 * The steps that are on and cannot run, for `/antiraid show`.
 *
 * @param settings - The settings of the Anti-Raid.
 * @param permissions - The permissions of the server the bot has.
 * @param channels - How many channels `moderation.lockdown-channels` lists.
 */
export function getBlockedAntiRaidSteps(
	settings: ResponseSettings,
	permissions: AntiRaidBotPermissions,
	channels: number
): Array<{ readonly step: AntiRaidResponseStep; readonly block: AntiRaidStepBlock }> {
	return getEnabledAntiRaidSteps(settings).flatMap((step) => {
		const block = getAntiRaidStepBlock(step, permissions, channels);
		return block === null ? [] : [{ step, block }];
	});
}

/**
 * The outcome of a step run on several channels.
 *
 * @param outcomes - What came of each channel.
 */
export function countAntiRaidChannelOutcomes(outcomes: ReadonlyArray<'done' | 'already' | 'failed'>): AntiRaidStepOutcome {
	return {
		kind: 'Channels',
		done: outcomes.filter((outcome) => outcome === 'done').length,
		already: outcomes.filter((outcome) => outcome === 'already').length,
		failed: outcomes.filter((outcome) => outcome === 'failed').length
	};
}

/**
 * A value raid mode changed: what it was, and what raid mode set. It is given back only while it is still what raid
 * mode set, so a change a moderator made meanwhile is kept.
 */
export interface AntiRaidChange<T> {
	readonly previous: T;
	readonly applied: T;
}

/**
 * Whether a value raid mode changed is given back: only while it is still what raid mode set.
 */
export function shouldRestoreAntiRaidChange<T>(change: AntiRaidChange<T>, current: T): boolean {
	return current === change.applied && current !== change.previous;
}

// Verification level

/**
 * The verification level raid mode raises a server to: a verified phone number, which the accounts made for a raid
 * seldom have. It is the highest level, so a server is never lowered.
 */
const AntiRaidVerificationLevel = GuildVerificationLevel.VeryHigh;

/**
 * The change of the verification level raid mode makes.
 *
 * @param current - The level of the server.
 * @returns The change, `null` when the server already has the level.
 */
export function getAntiRaidVerificationChange(current: GuildVerificationLevel): AntiRaidChange<GuildVerificationLevel> | null {
	return current >= AntiRaidVerificationLevel ? null : { previous: current, applied: AntiRaidVerificationLevel };
}

// Slowmode

const SlowmodeChannelTypes: ReadonlySet<ChannelType> = new Set([
	ChannelType.GuildText,
	ChannelType.GuildVoice,
	ChannelType.GuildStageVoice,
	ChannelType.GuildForum,
	ChannelType.GuildMedia
]);

/**
 * Whether a channel of `moderation.lockdown-channels` takes a slowmode: an announcement channel and a category do not.
 */
export function takesAntiRaidSlowmode(type: ChannelType): boolean {
	return SlowmodeChannelTypes.has(type);
}

/**
 * The change of the slowmode of a channel raid mode makes.
 *
 * @param current - The slowmode of the channel, in seconds.
 * @param slowmode - The slowmode of the settings, in seconds.
 * @returns The change, `null` when the channel already is as slow or slower.
 */
export function getAntiRaidSlowmodeChange(current: number, slowmode: number): AntiRaidChange<number> | null {
	return current >= slowmode ? null : { previous: current, applied: slowmode };
}

// Incident actions

/**
 * How far ahead Discord lets the invites and the direct messages be paused, in milliseconds.
 */
export const MaximumIncidentActionDuration = 86_400_000;

/**
 * When the invites and the direct messages are paused until, as Discord writes it: `null` when they are not.
 */
export interface AntiRaidIncidentActions {
	readonly invites: string | null;
	readonly dms: string | null;
}

function parseInstant(value: string | null): number | null {
	if (value === null) {
		return null;
	}
	const time = Date.parse(value);
	return Number.isNaN(time) ? null : time;
}

/**
 * The pause of the invites and the direct messages raid mode makes: until it ends, or later when the server already
 * paused them for longer, never past what Discord allows.
 *
 * @param current - The pauses of the server.
 * @param endsAt - When raid mode ends, in milliseconds.
 * @param now - The time, in milliseconds.
 * @returns The change, `null` when both are already paused until then.
 */
export function getAntiRaidIncidentActionsChange(
	current: AntiRaidIncidentActions,
	endsAt: number,
	now: number
): AntiRaidChange<AntiRaidIncidentActions> | null {
	const until = Math.min(endsAt, now + MaximumIncidentActionDuration);
	const pick = (value: string | null) => {
		const time = parseInstant(value);
		return time !== null && time >= until ? value : new Date(until).toISOString();
	};

	const applied = { invites: pick(current.invites), dms: pick(current.dms) };
	return applied.invites === current.invites && applied.dms === current.dms ? null : { previous: current, applied };
}

/**
 * What gives the invites and the direct messages back when raid mode ends: each pause that is still the one raid
 * mode set, and still running, goes back to the one the server had, or ends when that one is over too.
 *
 * @param change - The pause raid mode made.
 * @param current - The pauses of the server now.
 * @param now - The time, in milliseconds.
 * @returns The body of the request, `null` when there is nothing to give back.
 */
export function getAntiRaidIncidentActionsRestore(
	change: AntiRaidChange<AntiRaidIncidentActions>,
	current: AntiRaidIncidentActions,
	now: number
): RESTPutAPIGuildIncidentActionsJSONBody | null {
	const restore = (field: keyof AntiRaidIncidentActions): string | null | undefined => {
		const applied = parseInstant(change.applied[field]);
		const previous = parseInstant(change.previous[field]);
		if (applied === null || applied !== parseInstant(current[field]) || applied <= now || applied === previous) {
			return undefined;
		}
		return previous !== null && previous > now ? change.previous[field] : null;
	};

	const invites = restore('invites');
	const dms = restore('dms');
	if (invites === undefined && dms === undefined) {
		return null;
	}

	const body: RESTPutAPIGuildIncidentActionsJSONBody = {};
	if (invites !== undefined) {
		body.invites_disabled_until = invites;
	}
	if (dms !== undefined) {
		body.dms_disabled_until = dms;
	}
	return body;
}

/**
 * Everything raid mode changed in a server, kept until it ends so it can be given back, a restart included.
 */
export interface AntiRaidResponseState {
	/** When the raid mode started, so the end of an older one never gives back what a newer one changed. */
	readonly startedAt: number;
	readonly nativeBlock: AntiRaidChange<AntiRaidIncidentActions> | null;
	readonly verification: AntiRaidChange<GuildVerificationLevel> | null;
	/** The channels raid mode tried to lock down: the ones it did are told by their lockdown, which the bot started. */
	readonly lockdownChannels: ReadonlyArray<Snowflake>;
	readonly slowmodes: ReadonlyArray<AntiRaidChange<number> & { readonly channelId: Snowflake }>;
}

function sameIncidentActions(left: AntiRaidIncidentActions, right: AntiRaidIncidentActions): boolean {
	return parseInstant(left.invites) === parseInstant(right.invites) && parseInstant(left.dms) === parseInstant(right.dms);
}

function mergeChange<T>(
	older: AntiRaidChange<T> | null,
	newer: AntiRaidChange<T> | null,
	same: (left: T, right: T) => boolean = (left, right) => left === right
): AntiRaidChange<T> | null {
	if (newer === null) {
		return older;
	}
	// The newer raid mode started from what the older one applied, so the value to give back is the one before the
	// older. When it started from another value, a moderator set it in between, and that is the value to give back:
	return older !== null && same(newer.previous, older.applied) ? { previous: older.previous, applied: newer.applied } : newer;
}

/**
 * Adds to the state of a raid mode what an older one could not give back, so the end of the newer gives it back too.
 *
 * @remarks A newer raid mode reads the server as the older one left it: a level left raised looks like nothing to
 * change, and a change it makes starts from what the older one applied. So each change keeps the oldest `previous`,
 * unless the newer one started from another value: a moderator set it in between, and the newer change is kept as is.
 *
 * @param older - What an older raid mode could not give back.
 * @param newer - What the newer raid mode changes.
 * @returns The state of the newer raid mode.
 */
export function mergeAntiRaidResponseStates(older: AntiRaidResponseState, newer: AntiRaidResponseState): AntiRaidResponseState {
	const slowmodes = new Map(older.slowmodes.map((change) => [change.channelId, change]));
	for (const change of newer.slowmodes) {
		const merged = mergeChange(slowmodes.get(change.channelId) ?? null, change);
		slowmodes.set(change.channelId, merged === null ? change : { channelId: change.channelId, ...merged });
	}

	return {
		startedAt: newer.startedAt,
		nativeBlock: mergeChange(older.nativeBlock, newer.nativeBlock, sameIncidentActions),
		verification: mergeChange(older.verification, newer.verification),
		lockdownChannels: [...new Set([...older.lockdownChannels, ...newer.lockdownChannels])],
		slowmodes: [...slowmodes.values()]
	};
}

/**
 * Whether there is anything left to give back.
 */
export function hasAntiRaidResponseChanges(state: AntiRaidResponseState): boolean {
	return state.nativeBlock !== null || state.verification !== null || state.lockdownChannels.length > 0 || state.slowmodes.length > 0;
}

const isInstant = (value: unknown): value is string | null => value === null || typeof value === 'string';

function parseChange<T>(value: unknown, isValue: (entry: unknown) => entry is T): AntiRaidChange<T> | null {
	if (typeof value !== 'object' || value === null || !('previous' in value) || !('applied' in value)) {
		return null;
	}
	const { previous, applied } = value;
	return isValue(previous) && isValue(applied) ? { previous, applied } : null;
}

function isIncidentActions(value: unknown): value is AntiRaidIncidentActions {
	return typeof value === 'object' && value !== null && 'invites' in value && 'dms' in value && isInstant(value.invites) && isInstant(value.dms);
}

function isVerificationLevel(value: unknown): value is GuildVerificationLevel {
	return typeof value === 'number' && Number.isInteger(value) && value >= GuildVerificationLevel.None && value <= GuildVerificationLevel.VeryHigh;
}

function isSeconds(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function parseSlowmode(entry: unknown): Array<AntiRaidResponseState['slowmodes'][number]> {
	const change = parseChange(entry, isSeconds);
	if (change === null || typeof entry !== 'object' || entry === null || !('channelId' in entry) || typeof entry.channelId !== 'string') {
		return [];
	}
	return [{ ...change, channelId: entry.channelId }];
}

/**
 * Parses what Redis or the job of the end holds, once, at the boundary.
 *
 * @returns The state, `null` when it is not one.
 */
export function parseAntiRaidResponseState(value: unknown): AntiRaidResponseState | null {
	if (typeof value !== 'object' || value === null || !('startedAt' in value) || !('lockdownChannels' in value) || !('slowmodes' in value)) {
		return null;
	}
	const { startedAt, lockdownChannels, slowmodes } = value;
	if (typeof startedAt !== 'number' || !Array.isArray(lockdownChannels) || !Array.isArray(slowmodes)) {
		return null;
	}

	return {
		startedAt,
		nativeBlock: 'nativeBlock' in value ? parseChange(value.nativeBlock, isIncidentActions) : null,
		verification: 'verification' in value ? parseChange(value.verification, isVerificationLevel) : null,
		lockdownChannels: lockdownChannels.filter((entry): entry is Snowflake => typeof entry === 'string'),
		slowmodes: slowmodes.flatMap((entry: unknown) => parseSlowmode(entry))
	};
}
