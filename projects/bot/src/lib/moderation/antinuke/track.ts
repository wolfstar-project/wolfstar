import { getAntiNukeCategory, getAntiNukeWeight } from '#lib/moderation/antinuke/categories';
import { countAntiNukeActions, readAntiNukeRecentEntries } from '#lib/moderation/antinuke/counter';
import {
	appendToAntiNukeIncident,
	claimAntiNukeIncident,
	claimPendingAntiNukeIncident,
	openAntiNukeIncident,
	readOpenAntiNukeIncident,
	refreshAntiNukeIncidentMessage,
	releaseAntiNukeIncidentClaim,
	releasePendingAntiNukeIncident
} from '#lib/moderation/antinuke/incidents';
import { isAntiNukeThresholdCrossed, planAntiNukeResponse } from '#lib/moderation/antinuke/plan';
import { readAntiNukeTarget, takeAntiNukePunishment } from '#lib/moderation/antinuke/punish';
import { formatAntiNukeSeconds, getAntiNukeCategoryKey } from '#lib/moderation/antinuke/render';
import { readAntiNukeConfig, resolveAntiNukePolicy } from '#lib/moderation/antinuke/store';
import { isAntiNukeImmune } from '#lib/moderation/antinuke/trust';
import { createTranslator } from '#lib/structures/commands/utils';
import { claim, claimOnce, releaseClaim } from '#utils/claims';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { fetchT } from '@wolfstar/plugin-i18next';
import type { Guild, GuildAuditLogsEntry } from '@wolfstar/plugin-gateway';
import { AuditLogEvent, type Snowflake } from 'discord-api-types/v10';
import {
	fetchAntiNukeIncident,
	retryAntiNukeIncidentOutcome,
	type AntiNukeCategory,
	type AntiNukeIncidentCreateData,
	type AntiNukeIncidentEntry,
	type AntiNukePolicy
} from 'wolfstar-database';

const Root = 'events/anti-nuke';

/**
 * An action the Anti-Nuke counts.
 */
export interface AntiNukeAction {
	/**
	 * What the action is counted once by: an entry the gateway gives twice, and a ban that is both a case and an entry of
	 * the audit log, are one action.
	 */
	readonly id: string;
	readonly category: AntiNukeCategory;
	/**
	 * How many actions it stands for: a prune of members is one entry.
	 */
	readonly weight: number;
	readonly entry: AntiNukeIncidentEntry;
}

/**
 * What an audit log entry is as an action of the Anti-Nuke, `null` when it is not counted.
 *
 * @remarks A ban and a kick are counted by their target, not by the ID of the entry: the case a command of the bot makes
 * for a moderator is counted for them too (`trackAntiNukeCase`), and the two are one action.
 *
 * @param entry - The entry.
 * @param now - The time, in milliseconds.
 */
export function toAntiNukeAction(
	entry: Pick<GuildAuditLogsEntry, 'id' | 'action' | 'targetId' | 'changes' | 'extra'>,
	now = Date.now()
): AntiNukeAction | null {
	const category = getAntiNukeCategory(entry);
	if (category === null) return null;

	const id =
		entry.targetId !== null && (entry.action === AuditLogEvent.MemberBanAdd || entry.action === AuditLogEvent.MemberKick)
			? `${entry.action === AuditLogEvent.MemberBanAdd ? 'ban' : 'kick'}:${entry.targetId}`
			: entry.id;
	return {
		id,
		category,
		weight: getAntiNukeWeight(entry),
		entry: { id: entry.id, action: entry.action, targetId: entry.targetId, targetName: readTargetName(entry.changes), at: now }
	};
}

function readTargetName(changes: GuildAuditLogsEntry['changes']): string | null {
	const change = changes.find((change) => change.key === 'name');
	const name = change?.new ?? change?.old;
	return typeof name === 'string' ? name : null;
}

/**
 * Counts an entry of the audit log for its executor, and stops them when it crosses the threshold of its category.
 *
 * @remarks It never throws: what fails is logged, and the entry is still handed to the logs.
 *
 * @param guild - The guild.
 * @param entry - The entry.
 */
export async function trackAntiNukeAuditEntry(guild: Guild, entry: GuildAuditLogsEntry): Promise<void> {
	if (entry.executorId === null) return;

	const action = toAntiNukeAction(entry);
	if (action === null) return;

	await trackAntiNukeAction(guild, entry.executorId, action);
}

/**
 * Counts a ban or a kick a command of the bot made for a moderator: the audit log names the bot, which is never counted,
 * so the case is what tells who asked for it.
 *
 * @param guild - The guild.
 * @param moderatorId - Who asked for it.
 * @param userId - Who was banned or kicked.
 * @param kind - What it was.
 */
export async function trackAntiNukeCase(guild: Guild, moderatorId: Snowflake, userId: Snowflake, kind: 'ban' | 'kick'): Promise<void> {
	const now = Date.now();
	await trackAntiNukeAction(guild, moderatorId, {
		id: `${kind}:${userId}`,
		category: 'Members',
		weight: 1,
		entry: {
			id: `${kind}:${userId}`,
			action: kind === 'ban' ? AuditLogEvent.MemberBanAdd : AuditLogEvent.MemberKick,
			targetId: userId,
			targetName: null,
			at: now
		}
	});
}

async function trackAntiNukeAction(guild: Guild, executorId: Snowflake, action: AntiNukeAction): Promise<void> {
	try {
		await handleAntiNukeAction(guild, executorId, action);
	} catch (error) {
		container.logger.error(`[AntiNuke] Could not count action ${action.id} of ${executorId} in ${guild.id}:`, error);
	}
}

async function handleAntiNukeAction(guild: Guild, executorId: Snowflake, action: AntiNukeAction): Promise<void> {
	const botId = process.env.CLIENT_ID;
	if (executorId === botId) return;

	const { settings, policies } = await readAntiNukeConfig(guild.id);
	if (!settings.antiNukeEnabled) return;

	const policy = resolveAntiNukePolicy(policies, action.category);
	if (!policy.enabled) return;

	const member = await container.gatewayClient.members.fetch(guild.id, executorId).catch(() => null);
	if (isAntiNukeImmune(settings, { userId: executorId, roleIds: member?.roles.ids ?? [], ownerId: guild.ownerId, botId })) {
		container.logger.debug(`[AntiNuke] ${guild.id}: ${executorId} is immune, ${action.category} action ${action.id} not counted`);
		return;
	}

	const { count, added } = await countAntiNukeActions(guild.id, executorId, action.category, action, policy.window);
	if (!isAntiNukeThresholdCrossed(policy, count)) {
		container.logger.debug(
			`[AntiNuke] ${guild.id}: ${executorId} made ${count}/${policy.threshold} ${action.category} actions within ${policy.window}s`
		);
		return;
	}

	const context: ResponseContext = { guild, executorId, category: action.category, policy, watchBots: settings.antiNukeWatchBots, count };
	const open = await readOpenAntiNukeIncident(guild.id, executorId, action.category);
	if (open !== null) {
		// An entry the gateway gave again was already added to it:
		if (added) await appendToAntiNukeIncident(guild, open, action, member?.user?.bot ?? false);
		await retryFailedPunishment(context, open);
		return;
	}

	// The actions of a nuke reach several processes at once, the first one to claim it stops the executor:
	const token = await claimAntiNukeIncident(guild.id, executorId, action.category, policy.window);
	if (token === null) {
		container.logger.debug(`[AntiNuke] ${guild.id}: another process opens the ${action.category} incident of ${executorId}`);
		return;
	}

	// A claim kept while no incident was recorded would drop every later action of the executor for the whole window:
	let recorded = false;
	let pendingToken: string | null = null;
	try {
		pendingToken = await claimPendingAntiNukeIncident(guild.id, executorId, action.category);
		if (pendingToken === null) return;

		const { data, bot } = await respond(context);
		const entries = await readAntiNukeRecentEntries(guild.id, executorId, action.category, policy.window);
		const incident = await openAntiNukeIncident(guild, {
			data: { ...data, entries: entries.length === 0 ? [action.entry] : entries, actionCount: count },
			bot
		});
		recorded = incident !== null;
	} finally {
		if (pendingToken !== null) await releasePendingAntiNukeIncident(guild.id, executorId, action.category, pendingToken);
		if (!recorded) await releaseAntiNukeIncidentClaim(guild.id, executorId, action.category, token);
	}
}

/**
 * How long an incident whose punishment failed waits before it is tried again, in seconds: the punishment is tried again
 * with the next action of the executor, once in this time at most, since a rate limit is the likely cause.
 */
const RetryInterval = 10;

/**
 * How long a retry holds the incident at most, in seconds, should its process die before releasing it: longer than the
 * requests of a punishment take, so two retries never punish at once.
 */
const RetryLockLifetime = 120;

/**
 * What the response to who crossed a threshold needs.
 */
interface ResponseContext {
	readonly guild: Guild;
	readonly executorId: Snowflake;
	readonly category: AntiNukeCategory;
	readonly policy: AntiNukePolicy;
	readonly watchBots: boolean;
	readonly count: number;
}

/**
 * Reads what the bot can do to who crossed a threshold, and does it: the punishment of the policy, or nothing when it
 * cannot, which the incident reports.
 *
 * @returns What the incident records, but its actions, and whether the executor is an app.
 */
async function respond(context: ResponseContext): Promise<{ data: Omit<AntiNukeIncidentCreateData, 'entries' | 'actionCount'>; bot: boolean }> {
	const { guild, executorId, category, policy, count } = context;
	const target = await readAntiNukeTarget(guild, executorId);
	const response = planAntiNukeResponse(policy, target, context.watchBots);
	container.logger.debug(`[AntiNuke] ${guild.id}: ${executorId} crossed the ${category} threshold (${count}), ${JSON.stringify(response)}`);

	const base = { executorId, category, punishment: response.punishment, takenRoles: [] as Snowflake[], caseId: null };
	if (response.kind === 'Report') return { data: { ...base, outcome: 'Reported', detail: response.problem }, bot: target.bot };

	const t = createTranslator(await fetchT(guild));
	const reason = t(`${Root}:caseReason`, { count, category: t(getAntiNukeCategoryKey(category)), window: formatAntiNukeSeconds(policy.window) });
	try {
		const result = await takeAntiNukePunishment(guild, target, executorId, response.punishment, reason, policy.duration);
		return {
			data: { ...base, outcome: 'Punished', detail: null, takenRoles: [...result.takenRoles], caseId: result.caseId },
			bot: target.bot
		};
	} catch (error) {
		if (!(error instanceof DiscordAPIError)) container.logger.error(`[AntiNuke] Could not punish ${executorId} in ${guild.id}:`, error);
		return {
			data: { ...base, outcome: 'Failed', detail: error instanceof DiscordAPIError ? `refused:${error.message}` : 'failed' },
			bot: target.bot
		};
	}
}

/**
 * Tries the punishment of an open incident again when it failed, so a rate limit or another error that passed does not
 * leave the executor free for the rest of the window. A punishment that worked, or a reason not to punish them any more
 * (they left), is recorded on the incident and its message is edited; one that failed again is tried with a later action.
 */
async function retryFailedPunishment(context: ResponseContext, incidentId: string): Promise<void> {
	const { guild } = context;
	// The claim comes first: every action of a nuke reaches this, and the incident is read once in the interval at most.
	if (!(await claimOnce(`antinuke-retry:${incidentId}`, RetryInterval))) return;

	// A retry holds the incident until its punishment is saved: one that took longer than the interval would otherwise
	// punish again with the next one, and the first to save (the roles already taken, so none) would win.
	const lockKey = `antinuke-retrying:${incidentId}`;
	const token = await claim(lockKey, RetryLockLifetime);
	if (token === null) return;

	try {
		const incident = await fetchAntiNukeIncident(container.prisma.orm, guild.id, incidentId);
		if (incident === null || incident.outcome !== 'Failed' || incident.resolution !== null) return;

		container.logger.debug(`[AntiNuke] ${guild.id}: trying the punishment of incident ${incidentId} again`);
		const { data, bot } = await respond(context);
		if (data.outcome === 'Failed') return;

		const updated = await retryAntiNukeIncidentOutcome(container.prisma, incidentId, data);
		if (updated !== null) await refreshAntiNukeIncidentMessage(guild, incidentId, bot);
	} finally {
		await releaseClaim(lockKey, token);
	}
}
