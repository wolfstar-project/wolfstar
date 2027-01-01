import { fetchUserReportEnabled } from '#lib/database';
import { ModerationActions } from '#lib/moderation/actions/index';
import { createAntiRaidRule } from '#lib/moderation/antiraid/rule';
import { trackAntiRaidJoin } from '#lib/moderation/antiraid/track';
import type { AntiRaidJoinDecision } from '#lib/moderation/antiraid/track';
import { getAppealUrl, shouldLinkAppeal } from '#lib/moderation/appeals';
import { classifyDirectMessageError, fetchGuildT } from '#lib/moderation/common';
import { isVerificationAllowed, matchesVerificationRule, readVerificationSignals } from '#lib/verification/conditions';
import type { VerificationSignals, VerificationUser } from '#lib/verification/conditions';
import { canVerificationHold, getCurrentStage } from '#lib/verification/flow';
import { scheduleVerificationJob } from '#lib/verification/jobs';
import {
	describeVerificationError,
	describeVerificationMissingPermissions,
	describeVerificationRoleProblem,
	sendVerificationLog,
	VerificationEventsRoot
} from '#lib/verification/log';
import type { VerificationLogEntry, VerificationOutcome } from '#lib/verification/log';
import { beginVerificationLocked, fetchCurrentVerificationRow, getStageStart } from '#lib/verification/members';
import {
	getMissingVerificationChannelPermissions,
	getMissingVerificationPermissions,
	getVerificationRoleProblem,
	getVerificationTargetProblem
} from '#lib/verification/permissions';
import { planVerificationActions } from '#lib/verification/plan';
import type { VerificationPlan } from '#lib/verification/plan';
import { getVerificationStageUrl, renderVerificationAlert, renderVerificationDirectMessage } from '#lib/verification/render';
import { captureRefusal, takeBackRole } from '#lib/verification/roles';
import { hasSameVerificationRoles } from '#lib/verification/settings';
import { recordSharedBan } from '#lib/verification/sharedBans';
import { readVerificationConfig, withVerificationMemberLock } from '#lib/verification/store';
import type { GuildVerificationConfig } from '#lib/verification/store';
import { getModeration, getStickyRoles } from '#utils/functions';
import { TypeVariation } from '#utils/moderationConstants';
import { channelMention, roleMention } from '@discordjs/formatters';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import type { Guild, GuildMember, User } from '@wolfstar/plugin-gateway';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';
import type { Snowflake } from 'discord-api-types/v10';
import { createVerificationMember, deleteVerificationMember } from 'wolfstar-database';
import type { VerificationFlag, VerificationStage } from 'wolfstar-database';

const Root = VerificationEventsRoot;

/**
 * Reads what the rules look at of a user.
 */
function toVerificationUser(user: User): VerificationUser {
	return {
		id: user.id,
		username: user.username,
		globalName: user.globalName ?? null,
		avatar: user.avatar ?? null,
		bot: user.bot ?? false,
		flags: Number(user.flags.bitField)
	};
}

/**
 * Checks a member who joins a guild against the rules of its verification, does what the rules they match say, and
 * starts the stages they have to pass.
 *
 * @remarks
 *
 * Nothing is done while the module is off, but for the raid mode of the Anti-Raid, nor to a member of the allow list: an
 * allowed user, or one who holds an allowed role, the sticky roles they get back included. Every rule the member matches
 * runs, combined once ({@linkcode planVerificationActions}), and what was done is reported to the log. A member no rule
 * removed or held starts the stages for everybody.
 *
 * @param member - The member who joined.
 * @param now - When they joined, in milliseconds.
 * @returns What the rules asked for, `null` when none matched.
 */
export async function guardJoiningMember(member: GuildMember, now = Date.now()): Promise<VerificationPlan | null> {
	const { guildId } = member;
	// A failure of the Anti-Raid never keeps the rules from running:
	const raid = await trackAntiRaidJoin(member, now).catch((error: unknown): AntiRaidJoinDecision => {
		container.logger.error(`[AntiRaid] Could not track the join of a member of ${guildId}:`, error);
		return { kind: 'None' };
	});
	const config = await readVerificationConfig(guildId);
	const { settings, stages } = config;
	const enabled = settings.verificationEnabled;
	const rules = enabled ? config.rules : [];
	const holds = enabled && stages.some((stage) => stage.enabled);
	if (rules.length === 0 && !holds && raid.kind === 'None') {
		container.logger.debug(`[Verification] Member of ${guildId} not checked: enabled ${enabled}, no rule nor stage`);
		return null;
	}

	const user = member.user ?? (await member.fetchUser());
	const roleIds = [...member.roles.ids, ...(await (await getStickyRoles(member)).fetch(user.id))];
	if (isVerificationAllowed(settings, user.id, roleIds)) {
		container.logger.debug(`[Verification] ${user.id} of ${guildId} let through: allowed`);
		return null;
	}

	const signals = readVerificationSignals(toVerificationUser(user));
	const matched = rules.filter((rule) => matchesVerificationRule(rule, signals, now));
	container.logger.debug(`[Verification] ${user.id} of ${guildId} matched ${matched.length} of ${rules.length} rules`);
	// A member who joins in raid mode matches the rule of the mode too, the same way a rule of the guild does:
	const candidates = raid.kind === 'RaidMode' ? [...matched, createAntiRaidRule(guildId, raid.settings, raid.mode.startedAt)] : matched;
	const plan =
		candidates.length === 0
			? null
			: planVerificationActions(candidates, {
					directMessage: settings.verificationDirectMessage,
					canHold: canVerificationHold(config)
				});
	if (plan === null && !holds) {
		return null;
	}

	if (plan === null) {
		await withVerificationMemberLock(guildId, user.id, () => beginVerificationLocked(member, config));
		return null;
	}

	container.logger.debug(
		`[Verification] ${user.id} of ${guildId}: stopped with ${plan.stop.kind}, rules ${plan.rules.map((rule) => rule.id).join(', ')}`
	);
	const guild = await member.fetchGuild();
	const run: VerificationRun = { guild, t: await fetchGuildT(guild), member, user, config, plan, signals, now, errors: [] };
	const stopped = await withVerificationMemberLock(guildId, user.id, async () => {
		const result = await stopMember(run);
		if (result.outcome.kind === 'None') {
			// Nothing holds them: they pass the stages for everybody, as the others do.
			await beginVerificationLocked(member, config);
		}
		return result;
	});
	// The rest waits for nobody: in a raid it queues behind Discord's rate limits, and a member who presses the button
	// waits for the lock.
	await finishVerificationPlan(run, stopped);
	return plan;
}

interface VerificationRun {
	readonly guild: Guild;
	readonly t: TFunction<AnyNamespace>;
	readonly member: GuildMember;
	readonly user: User;
	readonly config: GuildVerificationConfig;
	readonly plan: VerificationPlan;
	readonly signals: VerificationSignals;
	readonly now: number;
	/** What went wrong, for the log: each step adds its own. */
	readonly errors: Array<string>;
}

type DirectMessageOutcome = Extract<VerificationLogEntry, { kind: 'Matched' }>['directMessage'];

/**
 * What was done to a member at once.
 */
interface StoppedMember {
	readonly outcome: VerificationOutcome;
	/** The stage a held member waits on. */
	readonly stage: VerificationStage | null;
	/** What came of the direct message a removed member got before the action, `null` when none was tried. */
	readonly directMessage: DirectMessageOutcome | null;
}

const NotStopped: StoppedMember = { outcome: { kind: 'None' }, stage: null, directMessage: null };

/**
 * Removes or holds a member, as the plan says. Call it under {@linkcode withVerificationMemberLock}.
 */
async function stopMember(run: VerificationRun): Promise<StoppedMember> {
	const { stop } = run.plan;
	if (stop.kind === 'Ban' || stop.kind === 'Kick') {
		return removeMember(run, stop.kind);
	}
	return stop.kind === 'Verify' ? holdMember(run) : NotStopped;
}

/**
 * Does what is left of a plan once the member is stopped, or not: the direct message, the roles and the alerts of the
 * rules, and the log.
 */
async function finishVerificationPlan(run: VerificationRun, { outcome, stage, directMessage: sent }: StoppedMember) {
	const { guild, user, plan, errors } = run;
	const directMessage = sent ?? (await tellMember(run, outcome.kind, stage));
	const removed = outcome.kind === 'Banned' || outcome.kind === 'Kicked';
	const roles = removed ? [] : await giveRoles(run, outcome.kind === 'Held');
	const alerts = await sendAlerts(run);
	container.logger.debug(
		`[Verification] ${user.id} of ${guild.id}: outcome ${outcome.kind}, direct message ${directMessage}, ${errors.length} errors`
	);

	sendVerificationLog(guild, run.config.settings.verificationLogChannel, user.toJSON(), {
		kind: 'Matched',
		rules: plan.rules.map((rule) => rule.name),
		signals: run.signals,
		outcome,
		noFlaggedStage: plan.noFlaggedStage,
		roles,
		alerts,
		directMessage,
		errors
	});
}

/**
 * Bans or kicks a member a rule stopped, as a case of the bot with the names of the rules in its reason. The direct
 * message is sent first, since the bot shares no server with the member afterwards, and only when the bot can act:
 * the one of the case is not sent, the member gets one in total.
 */
async function removeMember(run: VerificationRun, kind: 'Ban' | 'Kick'): Promise<StoppedMember> {
	const { guild, t, user, plan, errors } = run;
	const missing = await getMissingVerificationPermissions(guild.id, [kind === 'Ban' ? 'ban' : 'kick']);
	if (missing.length > 0) {
		errors.push(describeVerificationMissingPermissions(t, kind, missing));
		return NotStopped;
	}

	// The member is told what is done to them only when the bot can do it: the owner, and a member at or above the bot,
	// are refused before anything is sent.
	const problem = await getVerificationTargetProblem(t, guild, user.id, process.env.CLIENT_ID);
	if (problem !== null) {
		errors.push(t(`${Root}:errorTarget`, { action: t(`${Root}:action${kind}`), reason: problem }));
		return NotStopped;
	}

	const status = kind === 'Ban' ? 'Banned' : 'Kicked';
	const directMessage = await tellMember(run, status, null);

	const reason = t(`${Root}:caseReason`, { rules: plan.rules.map((rule) => rule.name) });
	let caseId: number;
	// The lock holds the logs of the guild back until the case is made, so the action is not tracked as a second one:
	const unlock = (await getModeration(guild)).createLock();
	try {
		const entry =
			kind === 'Ban'
				? await ModerationActions.ban.apply(guild, { user, reason }, { sendDirectMessage: false, context: 0 })
				: await ModerationActions.kick.apply(guild, { user, reason }, { sendDirectMessage: false });
		caseId = entry.id;
	} catch (error) {
		errors.push(describeVerificationError(t, kind, error));
		return { ...NotStopped, directMessage };
	} finally {
		unlock();
	}

	if (kind === 'Ban') {
		await recordSharedBan({ guildId: guild.id, userId: user.id, caseId, source: 'JoinGuard' });
	}
	// The case is made: a row the dashboard lacks is an error of the log, and nothing to undo.
	const unrecorded = await captureRefusal(
		createVerificationMember(container.prisma, {
			guildId: guild.id,
			userId: user.id,
			flag: toFlag(run),
			state: { status, resolution: 'Rule', caseId }
		})
	);
	if (unrecorded !== null) {
		errors.push(describeVerificationError(t, 'Record', unrecorded.error));
	}
	return { outcome: { kind: status, caseId }, stage: null, directMessage };
}

/**
 * Why a rule stopped the member, as their row keeps it.
 */
function toFlag({ plan, signals }: VerificationRun): VerificationFlag {
	const rule = plan.stop.kind === 'None' ? null : plan.stop.rule;
	return {
		ruleId: rule?.id ?? null,
		ruleName: rule?.name ?? '',
		accountCreatedAt: signals.accountCreatedAt,
		defaultAvatar: signals.defaultAvatar,
		generatedName: signals.generatedName
	};
}

/**
 * Holds a member a rule flagged: they get the pending role, and wait on the first of the stages for everybody and for the
 * flagged members. The stages they passed already in this stay, by pressing the button before the join was handled, are
 * not asked again.
 *
 * @remarks It is done whole or not at all. A member the pending role cannot be given to does not wait (the time limit
 * would read the missing role as let in by hand), and a member whose row or time limit cannot be written gets the role
 * taken back and their row deleted: a member never waits with nothing to let them in or remove them.
 */
async function holdMember(run: VerificationRun): Promise<StoppedMember> {
	const { guild, t, member, user, config, now, errors } = run;
	const { settings } = config;
	const fail = (reason: string): StoppedMember => {
		errors.push(t(`${Root}:errorHold`, { reason }));
		return NotStopped;
	};

	const flag = toFlag(run);
	const previous = await fetchCurrentVerificationRow(member, user.id);
	const passedStages = previous?.passedStages ?? [];
	const stage = getCurrentStage(config.stages, { flag, passedStages, stageId: null });
	// The plan only holds with a stage for the flagged members, which nobody passes before they are flagged:
	if (stage === null) {
		return fail(t(`${Root}:logNoFlaggedStage`));
	}

	if (hasSameVerificationRoles(settings)) {
		return fail(t(`${Root}:errorSameRoles`));
	}

	const pending = settings.verificationPendingRole;
	const reason = t(`${Root}:pendingRoleReason`);
	if (pending !== null) {
		const problem = await getVerificationRoleProblem(guild.id, pending);
		if (problem !== null) {
			return fail(t(`${Root}:errorRole`, { role: roleMention(pending), reason: describeVerificationRoleProblem(t, problem) }));
		}

		const refused = await captureRefusal(member.roles.add(pending, reason));
		if (refused !== null) {
			return fail(describeVerificationError(t, 'Hold', refused.error));
		}
	}

	const started = getStageStart(stage, member, true, now);
	try {
		const row = await createVerificationMember(container.prisma, {
			guildId: guild.id,
			userId: user.id,
			flag,
			state: { stage, ...started },
			passedStages
		});
		if (row.expiresAt !== null) {
			await scheduleOrDelete(row.id, row.expiresAt);
		}
	} catch (error) {
		if (pending !== null) {
			await takeBackRole(member, pending, reason);
		}
		return fail(describeVerificationError(t, 'Schedule', error));
	}

	return { outcome: { kind: 'Held', stage: stage.name, expiresAt: started.expiresAt }, stage, directMessage: null };
}

/**
 * Schedules the time limit of a row that was just made, or deletes the row when it cannot be.
 */
async function scheduleOrDelete(rowId: string, expiresAt: number) {
	const unscheduled = await captureRefusal(scheduleVerificationJob(rowId, expiresAt));
	if (unscheduled === null) {
		return;
	}

	const kept = await captureRefusal(deleteVerificationMember(container.prisma, rowId));
	if (kept !== null) {
		container.logger.error(`[Verification] Could not delete the row ${rowId} of a member who is not held:`, kept.error);
	}
	throw unscheduled.error;
}

/**
 * Gives a member the roles of the rules they matched.
 *
 * @remarks A rule can name the pending role. By now the member may have been let in, which took it, and nothing would take
 * it again: one who is held has it already, and the others get it under their lock, unless they were verified.
 *
 * @param held - Whether the member was held, with the pending role.
 * @returns The roles given.
 */
async function giveRoles(run: VerificationRun, held: boolean): Promise<Array<Snowflake>> {
	const { t, errors, member, user } = run;
	const pending = run.config.settings.verificationPendingRole;
	const given: Array<Snowflake> = [];
	for (const roleId of run.plan.roles) {
		if (held && roleId === pending) {
			given.push(roleId);
			continue;
		}

		const problem = await getVerificationRoleProblem(run.guild.id, roleId);
		if (problem !== null) {
			errors.push(t(`${Root}:errorRole`, { role: roleMention(roleId), reason: describeVerificationRoleProblem(t, problem) }));
			continue;
		}

		const rule = run.plan.rules.find((entry) => entry.roleId === roleId)?.name ?? '';
		try {
			const reason = t(`${Root}:ruleRoleReason`, { rule });
			if (roleId === pending) {
				const added = await withVerificationMemberLock(run.guild.id, user.id, async () => {
					const row = await fetchCurrentVerificationRow(member, user.id);
					if (row?.status === 'Verified') {
						return false;
					}
					await member.roles.add(roleId, reason);
					return true;
				});
				if (!added) {
					continue;
				}
			} else {
				await member.roles.add(roleId, reason);
			}
			given.push(roleId);
		} catch (error) {
			errors.push(describeVerificationError(t, 'Roles', error));
		}
	}

	return given;
}

/**
 * Alerts the moderators in the channels of the rules a member matched.
 *
 * @returns The channels alerted.
 */
async function sendAlerts(run: VerificationRun): Promise<Array<Snowflake>> {
	const { t, errors } = run;
	const sent: Array<Snowflake> = [];
	for (const alert of run.plan.alerts) {
		const channel = channelMention(alert.channelId);
		const missing = await getMissingVerificationChannelPermissions(run.guild.id, alert.channelId);
		if (missing === null) {
			errors.push(t(`${Root}:errorAlert`, { channel, reason: t(`${Root}:channelProblemUnknown`) }));
			continue;
		}
		if (missing.length > 0) {
			errors.push(t(`${Root}:errorAlert`, { channel, reason: t(`${Root}:channelProblemMissing`, { missing }) }));
			continue;
		}

		try {
			await container.gatewayClient.api.channels.createMessage(
				alert.channelId,
				renderVerificationAlert(t, run.user.id, alert.rules, run.signals)
			);
			sent.push(alert.channelId);
		} catch (error) {
			if (!(error instanceof DiscordAPIError)) {
				container.logger.error(`[Verification] Could not alert in ${alert.channelId}:`, error);
			}
			errors.push(
				t(`${Root}:errorAlert`, { channel, reason: error instanceof DiscordAPIError ? error.message : t(`${Root}:channelProblemUnknown`) })
			);
		}
	}

	return sent;
}

/**
 * Sends the one direct message of the module, when the plan says so: what became of the member. One who is held gets it
 * always, it says how to be let in; the others not when they turned the moderation direct messages off.
 */
async function tellMember(
	run: VerificationRun,
	outcome: VerificationOutcome['kind'],
	stage: VerificationStage | null
): Promise<DirectMessageOutcome> {
	const { guild, t, user, config, plan } = run;
	if (!plan.directMessage) {
		return 'None';
	}
	if (outcome !== 'Held' && !(await fetchUserReportEnabled(user.id))) {
		return 'None';
	}

	const content = renderVerificationDirectMessage(t, {
		server: guild.name,
		content: config.settings.verificationDirectMessageContent,
		outcome,
		verifyUrl: stage === null ? null : getVerificationStageUrl(guild.id, stage, config.message),
		appealUrl: outcome === 'Banned' && (await shouldLinkAppeal(guild.id, TypeVariation.Ban, false)) ? getAppealUrl(guild.id) : null
	});
	try {
		await user.send({ content });
		return 'Sent';
	} catch (error) {
		// A member with closed direct messages, or none in common with the bot, is what the log says, anything else is logged:
		if (classifyDirectMessageError(error) === 'failed') {
			container.logger.error(`[Verification] Could not send the direct message of ${user.id}:`, error);
		}
		return 'Undelivered';
	}
}
