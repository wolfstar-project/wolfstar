import { getAntiNukeCategory, getAntiNukeWeight } from '#lib/moderation/antinuke/categories';
import { countAntiNukeActions, readAntiNukeRecentEntries } from '#lib/moderation/antinuke/counter';
import { appendToAntiNukeIncident, claimAntiNukeIncident, openAntiNukeIncident, readOpenAntiNukeIncident } from '#lib/moderation/antinuke/incidents';
import { isAntiNukeThresholdCrossed, planAntiNukeResponse } from '#lib/moderation/antinuke/plan';
import { readAntiNukeTarget, takeAntiNukePunishment } from '#lib/moderation/antinuke/punish';
import { formatAntiNukeSeconds, getAntiNukeCategoryKey } from '#lib/moderation/antinuke/render';
import { readAntiNukeConfig, resolveAntiNukePolicy } from '#lib/moderation/antinuke/store';
import { isAntiNukeImmune } from '#lib/moderation/antinuke/trust';
import { createTranslator } from '#lib/structures/commands/utils';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { fetchT } from '@wolfstar/plugin-i18next';
import type { Guild, GuildAuditLogsEntry } from '@wolfstar/plugin-gateway';
import { AuditLogEvent, type Snowflake } from 'discord-api-types/v10';
import type { AntiNukeCategory, AntiNukeIncidentCreateData, AntiNukeIncidentEntry } from 'wolfstar-database';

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

	const count = await countAntiNukeActions(guild.id, executorId, action.category, action, policy.window);
	if (!isAntiNukeThresholdCrossed(policy, count)) {
		container.logger.debug(
			`[AntiNuke] ${guild.id}: ${executorId} made ${count}/${policy.threshold} ${action.category} actions within ${policy.window}s`
		);
		return;
	}

	const open = await readOpenAntiNukeIncident(guild.id, executorId, action.category);
	if (open !== null) {
		await appendToAntiNukeIncident(guild, open, action.entry, member?.user?.bot ?? false);
		return;
	}

	// The actions of a nuke reach several processes at once, the first one to claim it stops the executor:
	if (!(await claimAntiNukeIncident(guild.id, executorId, action.category, policy.window))) {
		container.logger.debug(`[AntiNuke] ${guild.id}: another process opens the ${action.category} incident of ${executorId}`);
		return;
	}

	const target = await readAntiNukeTarget(guild, executorId);
	const response = planAntiNukeResponse(policy, target, settings.antiNukeWatchBots);
	container.logger.debug(`[AntiNuke] ${guild.id}: ${executorId} crossed the ${action.category} threshold (${count}), ${JSON.stringify(response)}`);

	let data: Omit<AntiNukeIncidentCreateData, 'entries'>;
	if (response.kind === 'Report') {
		data = {
			executorId,
			category: action.category,
			punishment: response.punishment,
			outcome: 'Reported',
			detail: response.problem,
			takenRoles: [],
			caseId: null
		};
	} else {
		const t = createTranslator(await fetchT(guild));
		const reason = t(`${Root}:caseReason`, {
			count,
			category: t(getAntiNukeCategoryKey(action.category)),
			window: formatAntiNukeSeconds(policy.window)
		});
		try {
			const result = await takeAntiNukePunishment(guild, target, executorId, response.punishment, reason, policy.duration);
			data = {
				executorId,
				category: action.category,
				punishment: response.punishment,
				outcome: 'Punished',
				detail: null,
				takenRoles: result.takenRoles,
				caseId: result.caseId
			};
		} catch (error) {
			const detail = error instanceof DiscordAPIError ? `refused:${error.message}` : 'failed';
			if (!(error instanceof DiscordAPIError)) container.logger.error(`[AntiNuke] Could not punish ${executorId} in ${guild.id}:`, error);
			data = {
				executorId,
				category: action.category,
				punishment: response.punishment,
				outcome: 'Failed',
				detail,
				takenRoles: [],
				caseId: null
			};
		}
	}

	const entries = await readAntiNukeRecentEntries(guild.id, executorId, action.category, policy.window);
	await openAntiNukeIncident(guild, {
		data: { ...data, entries: entries.length === 0 ? [action.entry] : entries },
		bot: target.bot,
		count
	});
}
