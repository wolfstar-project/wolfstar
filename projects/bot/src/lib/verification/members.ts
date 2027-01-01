import { resolveOnErrorCodes } from '#common';
import { fetchUserReportEnabled } from '#lib/database';
import { ModerationActions } from '#lib/moderation/actions/index';
import { fetchGuildT } from '#lib/moderation/common';
import { isVerificationAllowed } from '#lib/verification/conditions';
import { canStartStage, decideVerificationAnswer, getCurrentStage, getVerificationDeadline, isOfCurrentStay } from '#lib/verification/flow';
import type { VerificationFailureReason } from '#lib/verification/flow';
import { cancelVerificationTimeLimit, ensureVerificationTimeLimit, scheduleVerificationRetry } from '#lib/verification/jobs';
import { getVerificationErrorReason, sendVerificationLog } from '#lib/verification/log';
import type { VerificationFailureOutcome, VerificationMeasure } from '#lib/verification/log';
import { getMissingVerificationPermissions, getVerificationTargetProblem } from '#lib/verification/permissions';
import { captureRefusal, giveAdmissionRoles } from '#lib/verification/roles';
import { readVerificationConfig, withVerificationMemberLock } from '#lib/verification/store';
import type { GuildVerificationConfig } from '#lib/verification/store';
import { getModeration } from '#utils/functions';
import type { LogMessageOptions } from '#utils/functions';
import { container } from '@wolfstar/http-framework';
import type { Guild, GuildMember, User } from '@wolfstar/plugin-gateway';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';
import { GuildMemberFlags, RESTJSONErrorCodes } from 'discord-api-types/v10';
import type { Snowflake } from 'discord-api-types/v10';
import { createVerificationMember, fetchLatestVerificationMember, leaveVerificationMember, updateWaitingVerificationMember } from 'wolfstar-database';
import type { VerificationFlag, VerificationMember, VerificationStage } from 'wolfstar-database';

/**
 * Where a member is in the verification of a guild:
 * - `Done`: they have no stage to pass, they are in.
 * - `Waiting`: they are on a stage now.
 * - `AwaitNativeOnboarding`: their stage starts once they complete Discord's onboarding.
 * - `Refused`: they have no stage left, but Discord refused to let them in, so they still wait.
 */
export type VerificationStep =
	| { readonly kind: 'Done' }
	| { readonly kind: 'Waiting'; readonly stage: VerificationStage; readonly row: VerificationMember }
	| { readonly kind: 'AwaitNativeOnboarding'; readonly stage: VerificationStage; readonly row: VerificationMember }
	| { readonly kind: 'Refused'; readonly error: string };

/**
 * Whether a member completed Discord's own onboarding of the guild.
 */
export function hasCompletedNativeOnboarding(member: Pick<GuildMember, 'flags'>): boolean {
	return member.flags.has(GuildMemberFlags.CompletedOnboarding);
}

/**
 * Reads a member of a guild afresh, with their join time, their roles and their flags, or `null` when they are not one
 * anymore.
 */
export function fetchVerificationGuildMember(guildId: Snowflake, userId: Snowflake): Promise<GuildMember | null> {
	return resolveOnErrorCodes(container.gatewayClient.members.fetch(guildId, userId, { force: true }), RESTJSONErrorCodes.UnknownMember);
}

/**
 * What ends the stay of a member. Who left and joined again within {@linkcode VerificationStayTolerance} still has such
 * a row as their latest one.
 */
const EndedStay: ReadonlySet<VerificationMember['status']> = new Set(['Left', 'Kicked', 'Banned']);

/**
 * Reads the row of the current stay of a member, `null` when they have none: they wait, were verified, or failed.
 */
export async function fetchCurrentVerificationRow(member: GuildMember, userId: Snowflake): Promise<VerificationMember | null> {
	const row = await fetchLatestVerificationMember(container.prisma.orm, member.guildId, userId);
	return row !== null && !EndedStay.has(row.status) && isOfCurrentStay(row, member.joinedTimestamp) ? row : null;
}

/**
 * When a stage starts for a member, and when its time runs out: not at all for now when the stage waits for Discord's
 * onboarding.
 *
 * @param start - Whether it may start: nothing starts while the module is off.
 */
export function getStageStart(
	stage: VerificationStage,
	member: Pick<GuildMember, 'flags'>,
	start: boolean,
	now = Date.now()
): { readonly startedAt: number | null; readonly expiresAt: number | null } {
	const startedAt = start && canStartStage(stage, hasCompletedNativeOnboarding(member)) ? now : null;
	return { startedAt, expiresAt: getVerificationDeadline(stage, { stageStartedAt: startedAt }) };
}

function toStep(stage: VerificationStage, row: VerificationMember): VerificationStep {
	return row.stageStartedAt === null && stage.trigger === 'NativeOnboarding'
		? { kind: 'AwaitNativeOnboarding', stage, row }
		: { kind: 'Waiting', stage, row };
}

/**
 * Starts the stages of a member no rule flagged, when they join. A row they have already means they pressed the button
 * before the join was handled: their stage runs. Call it under {@linkcode withVerificationMemberLock}.
 *
 * @param member - The member, with their join time and their flags.
 * @param config - The verification of the guild.
 * @param flag - Why a rule flagged them, for a member who was held already and has no row.
 */
export async function beginVerificationLocked(
	member: GuildMember,
	config: GuildVerificationConfig,
	flag: VerificationFlag | null = null
): Promise<VerificationStep | null> {
	const { id: userId } = member;
	if (userId === null || !config.settings.verificationEnabled || member.user?.bot) {
		return null;
	}

	const current = await fetchCurrentVerificationRow(member, userId);
	if (current !== null) {
		return null;
	}
	const from = flag === null ? null : { flag, passedStages: [], stageId: null, trust: null, linkedAccounts: 0 };
	return startVerification(member, userId, config, from);
}

/**
 * Reads where a member who pressed the button is, and starts what can start, a stage they failed included. Nothing is
 * done while the module is off, nor for a bot. Call it under {@linkcode withVerificationMemberLock}.
 *
 * @param member - The member as Discord has them now, read under the lock.
 * @param config - The verification of the guild.
 * @returns Where the member is, `null` when the verification does nothing for them.
 */
export async function advanceVerificationLocked(member: GuildMember, config: GuildVerificationConfig): Promise<VerificationStep | null> {
	const { id: userId } = member;
	if (userId === null || !config.settings.verificationEnabled || member.user?.bot) {
		return null;
	}

	const row = await fetchCurrentVerificationRow(member, userId);
	container.logger.debug(`[Verification] ${userId} in ${member.guildId}: ${row === null ? 'no row' : `${row.status}, stage ${row.stageId}`}`);
	switch (row?.status) {
		case 'Waiting':
			return settleVerificationLocked(member, config, row, { start: true });
		case 'Verified':
			return { kind: 'Done' };
		case 'Failed':
			return startVerification(member, userId, config, row);
		default:
			if (isVerificationAllowed(config.settings, userId, member.roles.ids)) {
				return { kind: 'Done' };
			}
			return startVerification(member, userId, config, null);
	}
}

/**
 * How long after they joined a member still counts as one who is joining.
 */
const RecentJoin = 86_400_000;

/**
 * Starts the stage of a member who completed Discord's onboarding, when they wait on one that starts then.
 *
 * @remarks A member who joined with the module on has a row. One with no row was there before it, and no time limit ever
 * removes them: nothing starts, but for who joined less than a day ago and completes the onboarding now. The bot did not
 * see them join, or the one of before the merge did, which made their row only at this point.
 *
 * @param completedNow - Whether this update is the one that completed the onboarding. The gateway may not know what an
 * update of a member changed, so any update can end up here.
 * @returns Where the member is, `null` when nothing started.
 */
export async function startAfterNativeOnboarding(guildId: Snowflake, userId: Snowflake, completedNow: boolean): Promise<VerificationStep | null> {
	const config = await readVerificationConfig(guildId);
	if (!config.settings.verificationEnabled || !config.stages.some((stage) => stage.enabled && stage.trigger === 'NativeOnboarding')) {
		return null;
	}

	return withVerificationMemberLock(guildId, userId, async () => {
		const member = await fetchVerificationGuildMember(guildId, userId);
		if (member === null) {
			return null;
		}

		const row = await fetchCurrentVerificationRow(member, userId);
		if (row === null) {
			return completedNow && isJoiningWithNoRow(member, userId, config) ? beginVerificationLocked(member, config) : null;
		}
		if (row.status !== 'Waiting' || row.stageStartedAt !== null) {
			return null;
		}
		if (getCurrentStage(config.stages, row)?.trigger !== 'NativeOnboarding') {
			return null;
		}
		return settleVerificationLocked(member, config, row, { start: true });
	});
}

/**
 * Whether a member joined less than a day ago.
 */
export function isRecentJoin(member: Pick<GuildMember, 'joinedTimestamp'>): boolean {
	return member.joinedTimestamp !== null && Date.now() - member.joinedTimestamp < RecentJoin;
}

function isJoiningWithNoRow(member: GuildMember, userId: Snowflake, config: GuildVerificationConfig): boolean {
	const first = getCurrentStage(config.stages, { flag: null, passedStages: [], stageId: null });
	return first?.trigger === 'NativeOnboarding' && isRecentJoin(member) && !isVerificationAllowed(config.settings, userId, member.roles.ids);
}

/**
 * Makes the row of a member on the first stage they have to pass.
 *
 * @param from - What they keep: their row that failed, or why they are held. `null` when they have nothing.
 */
async function startVerification(
	member: GuildMember,
	userId: Snowflake,
	config: GuildVerificationConfig,
	from: Pick<VerificationMember, 'flag' | 'passedStages' | 'stageId' | 'trust' | 'linkedAccounts'> | null
): Promise<VerificationStep> {
	const progress = { flag: from?.flag ?? null, passedStages: from?.passedStages ?? [], stageId: from?.stageId ?? null };
	const base = {
		guildId: member.guildId,
		userId,
		flag: progress.flag,
		passedStages: progress.passedStages,
		trust: from?.trust ?? null,
		linkedAccounts: from?.linkedAccounts ?? 0
	};

	const stage = getCurrentStage(config.stages, progress);
	if (stage === null) {
		// Nobody waits without a stage. A member who failed one that is gone since, or who is held, has to be let in:
		if (from === null) {
			return { kind: 'Done' };
		}

		const refused = await admitFlagged(member, config, from);
		if (refused !== null) {
			return { kind: 'Refused', error: refused };
		}
		await createVerificationMember(container.prisma, { ...base, state: { status: 'Verified', resolution: 'Stages' } });
		return { kind: 'Done' };
	}

	const row = await createVerificationMember(container.prisma, { ...base, state: { stage, ...getStageStart(stage, member, true) } });
	container.logger.debug(`[Verification] ${userId} in ${member.guildId} starts the stage ${stage.id}, row ${row.id}`);
	await ensureVerificationTimeLimit(row);
	return toStep(stage, row);
}

/**
 * Brings the row of a member who waits to where the stages of the guild, as they are now, put them: on the same stage,
 * on the next one when theirs was deleted or disabled, or in when none is left. Call it under
 * {@linkcode withVerificationMemberLock}.
 *
 * @param member - The member as Discord has them now.
 * @param config - The verification of the guild.
 * @param row - Their row, which waits.
 * @param options.start - Whether a stage that did not start may start now.
 * @param options.retry - Whether a job is scheduled when Discord refuses to let them in; the job itself throws instead.
 */
export async function settleVerificationLocked(
	member: GuildMember,
	config: GuildVerificationConfig,
	row: VerificationMember,
	{ start, retry = true }: { readonly start: boolean; readonly retry?: boolean }
): Promise<VerificationStep> {
	const stage = getCurrentStage(config.stages, row);
	if (stage === null) {
		const refused = await admitFlagged(member, config, row);
		if (refused !== null) {
			if (retry) {
				await scheduleVerificationRetry(row.id);
			}
			return { kind: 'Refused', error: refused };
		}

		await updateWaitingVerificationMember(container.prisma, row, { state: { status: 'Verified', resolution: 'Stages' } });
		await cancelVerificationTimeLimit(row);
		return { kind: 'Done' };
	}

	if (stage.id === row.stageId && row.stageStartedAt !== null) {
		const current = { ...row, expiresAt: getVerificationDeadline(stage, row) };
		if (current.expiresAt !== row.expiresAt) {
			await updateWaitingVerificationMember(container.prisma, row, { expiresAt: current.expiresAt });
		}
		await ensureVerificationTimeLimit(current);
		return toStep(stage, current);
	}

	const started = getStageStart(stage, member, start && config.settings.verificationEnabled);
	if (stage.id === row.stageId && started.startedAt === null) {
		return toStep(stage, row);
	}

	await updateWaitingVerificationMember(container.prisma, row, { state: { stage, ...started } });
	await cancelVerificationTimeLimit(row);
	const moved = withStage(row, stage, started);
	container.logger.debug(
		`[Verification] The row ${row.id} goes from the stage ${row.stageId} to ${stage.id}, started ${started.startedAt !== null}`
	);
	await ensureVerificationTimeLimit(moved);
	return toStep(stage, moved);
}

function withStage(
	row: VerificationMember,
	stage: VerificationStage,
	{ startedAt, expiresAt }: ReturnType<typeof getStageStart>
): VerificationMember {
	return { ...row, stageId: stage.id, stageName: stage.name, attempts: 0, stageStartedAt: startedAt, expiresAt };
}

/**
 * Verifies a member a moderator let in with the roles alone. No role is changed.
 */
export async function resolveLetInByHand(member: GuildMember, config: GuildVerificationConfig, row: VerificationMember) {
	const resolved = await updateWaitingVerificationMember(container.prisma, row, {
		state: { status: 'Verified', resolution: 'Moderator', moderatorId: null }
	});
	if (!resolved) {
		return;
	}

	await cancelVerificationTimeLimit(row);
	const guild = await member.fetchGuild();
	const user = await fetchMemberUser(member);
	sendVerificationLog(guild, config.settings.verificationLogChannel, user.toJSON(), { kind: 'VerifiedByHand' });
}

async function fetchMemberUser(member: GuildMember): Promise<User> {
	return member.user ?? (await member.fetchUser());
}

/**
 * Gives and takes the roles that let a flagged member in. What Discord refuses is sent to the log. A member no rule
 * flagged never had them, so nothing is done.
 *
 * @returns Why they could not be let in, `null` when they are.
 */
async function admitFlagged(member: GuildMember, config: GuildVerificationConfig, row: Pick<VerificationMember, 'flag'>): Promise<string | null> {
	if (row.flag === null) {
		return null;
	}

	const guild = await member.fetchGuild();
	const admitted = await giveAdmissionRoles(await fetchGuildT(guild), member, config.settings);
	if (admitted.ok) {
		return null;
	}

	const user = await fetchMemberUser(member);
	sendVerificationLog(guild, config.settings.verificationLogChannel, user.toJSON(), { kind: 'NotLetIn', error: admitted.error.detail });
	return admitted.error.detail;
}

/**
 * What a member passing a stage led to:
 * - `Passed`: the stage is passed, and `next` is where they are now.
 * - `RoleRefused`: Discord refused a role (the one of the stage, or the ones that let them in), so the row still waits on
 *   the stage: the member answers again to get it.
 * - `Stale`: the row no longer waited there.
 */
export type VerificationPassResult =
	| { readonly kind: 'Passed'; readonly next: VerificationStep }
	| { readonly kind: 'RoleRefused'; readonly error: string }
	| { readonly kind: 'Stale' };

/**
 * Passes a stage for a member: its role is given, and the row goes to the next stage, or is verified when none is left,
 * a flagged member getting the verified role for the pending one. Call it under {@linkcode withVerificationMemberLock}.
 *
 * @remarks The roles go first. A stage that is passed is never shown again, so a role Discord refused would be lost for
 * good. It works while the module is off too, but the next stage does not start then.
 *
 * @param member - The member as Discord has them now.
 * @param config - The verification of the guild.
 * @param stage - The stage they pass.
 * @param row - Their row, which waits on it.
 * @param measure - What the page measured, for a `Trust` stage.
 */
export async function passVerificationStageLocked(
	member: GuildMember,
	config: GuildVerificationConfig,
	stage: VerificationStage,
	row: VerificationMember,
	measure: VerificationMeasure | null = null
): Promise<VerificationPassResult> {
	const guild = await member.fetchGuild();
	const t = await fetchGuildT(guild);
	const user = await fetchMemberUser(member);
	const log = config.settings.verificationLogChannel;
	if (stage.roleId !== null) {
		const refused = await captureRefusal(member.roles.add(stage.roleId, t('events/verification:reasonPassed', { stage: stage.name })));
		if (refused !== null) {
			const error = getVerificationErrorReason(t, refused.error);
			sendVerificationLog(guild, log, user.toJSON(), { kind: 'StageRoleRefused', stage: stage.name, roleId: stage.roleId, error });
			return { kind: 'RoleRefused', error };
		}
	}

	const passedStages = [...row.passedStages, stage.id];
	const next = getCurrentStage(config.stages, { flag: row.flag, passedStages, stageId: null });
	const following = next === null ? null : { stage: next, ...getStageStart(next, member, config.settings.verificationEnabled) };
	if (following === null) {
		const error = await admitFlagged(member, config, row);
		if (error !== null) {
			return { kind: 'RoleRefused', error };
		}
	}

	const changed = await updateWaitingVerificationMember(container.prisma, row, {
		state: following ?? { status: 'Verified', resolution: 'Stages' },
		passedStages,
		...measure
	});
	if (!changed) {
		return { kind: 'Stale' };
	}

	await cancelVerificationTimeLimit(row);
	sendVerificationLog(guild, log, user.toJSON(), { kind: 'StagePassed', stage: stage.name, roleId: stage.roleId, measure });
	if (following === null) {
		return { kind: 'Passed', next: { kind: 'Done' } };
	}

	const moved = withStage({ ...row, passedStages }, following.stage, following);
	await ensureVerificationTimeLimit(moved);
	return { kind: 'Passed', next: toStep(following.stage, moved) };
}

/**
 * What failing a member led to:
 * - `Failed`: the failure action was taken, and the row is resolved.
 * - `Refused`: Discord refused the failure action, so the row still waits and the action is tried again.
 * - `Stale`: the row no longer waited there.
 */
export type VerificationFailResult = 'Failed' | 'Refused' | 'Stale';

/**
 * Fails a member on a stage: its failure action is taken as a case of the bot, the row is resolved, and the log is
 * sent. Call it under {@linkcode withVerificationMemberLock}, with a row read under it that still waits.
 *
 * @remarks The row is resolved only once the action is taken. A row that failed is never failed again, so a kick
 * Discord refused would leave the member in the guild for good. When it is refused, the row still waits and a job tries
 * again later; the job itself passes `retry: false`, since it throws to be tried again.
 */
export async function failVerificationStageLocked(
	guild: Guild,
	config: GuildVerificationConfig,
	stage: VerificationStage,
	row: VerificationMember,
	reason: VerificationFailureReason,
	{ retry = true }: { readonly retry?: boolean } = {}
): Promise<VerificationFailResult> {
	const user = await container.gatewayClient.users.fetch(row.userId);
	const outcome = await takeFailureAction(guild, stage, user, row.flag !== null);
	sendVerificationLog(guild, config.settings.verificationLogChannel, user.toJSON(), { kind: 'StageFailed', stage: stage.name, reason, outcome });

	if (outcome.kind === 'Refused') {
		if (retry) {
			await scheduleVerificationRetry(row.id);
		}
		return 'Refused';
	}

	const resolved = await updateWaitingVerificationMember(container.prisma, row, {
		state: {
			status: outcome.kind === 'Kicked' ? 'Kicked' : 'Failed',
			resolution: reason,
			caseId: outcome.kind === 'None' ? null : outcome.caseId
		}
	});
	if (!resolved) {
		container.logger.warn(`[Verification] The row ${row.id} no longer waited once its failure action was taken.`);
		return 'Stale';
	}

	if (reason === 'Attempts') {
		await cancelVerificationTimeLimit(row);
	}
	return 'Failed';
}

async function takeFailureAction(guild: Guild, stage: VerificationStage, user: User, flagged: boolean): Promise<VerificationFailureOutcome> {
	if (stage.failureAction === 'None') {
		return { kind: 'None' };
	}

	const t = await fetchGuildT(guild);
	// The direct message of a case is sent before its action, so what the bot cannot do is refused before it is:
	const problem = await findFailureActionProblem(t, guild, stage.failureAction, user.id);
	if (problem !== null) {
		return { kind: 'Refused', action: stage.failureAction, error: problem };
	}

	const reason = t('events/verification:reasonFailed', { stage: stage.name });
	// A member a rule stopped is told why they were kicked; the others just saw that they failed.
	const sendDirectMessage = flagged && (await fetchUserReportEnabled(user.id));
	// The lock holds the logs of the guild back until the case is made, so the action is not tracked as a second one:
	const unlock = (await getModeration(guild)).createLock();
	try {
		if (stage.failureAction === 'Kick') {
			const entry = await ModerationActions.kick.apply(guild, { user, reason }, { sendDirectMessage });
			return { kind: 'Kicked', caseId: entry.id };
		}

		const duration = (stage.failureTimeout ?? 0) * 1000;
		const entry = await ModerationActions.timeout.apply(guild, { user, reason, duration }, { sendDirectMessage });
		return { kind: 'TimedOut', caseId: entry.id };
	} catch (error) {
		return { kind: 'Refused', action: stage.failureAction, error: getVerificationErrorReason(t, error) };
	} finally {
		unlock();
	}
}

async function findFailureActionProblem(
	t: TFunction<AnyNamespace>,
	guild: Guild,
	action: 'Kick' | 'Timeout',
	userId: Snowflake
): Promise<string | null> {
	const missing = await getMissingVerificationPermissions(guild.id, [action === 'Kick' ? 'kick' : 'timeout']);
	if (missing.length > 0) {
		return t('events/verification:channelProblemMissing', { missing });
	}
	return getVerificationTargetProblem(t, guild, userId, process.env.CLIENT_ID);
}

/**
 * Counts a wrong answer, or fails the member when it was their last attempt. Call it under
 * {@linkcode withVerificationMemberLock}.
 *
 * @returns The attempts left, `0` when the member failed, `null` when the row no longer waited there.
 */
export async function recordWrongVerificationAnswerLocked(
	guild: Guild,
	config: GuildVerificationConfig,
	stage: VerificationStage,
	row: VerificationMember
): Promise<number | null> {
	const outcome = decideVerificationAnswer(stage, row, false);
	const attempts = row.attempts + 1;
	if (!(await updateWaitingVerificationMember(container.prisma, row, { attempts }))) {
		return null;
	}
	if (outcome.kind === 'Wrong') {
		return outcome.attemptsLeft;
	}

	const failed = await failVerificationStageLocked(guild, config, stage, { ...row, attempts }, 'Attempts');
	return failed === 'Stale' ? null : 0;
}

/**
 * Marks as left a member who waited and left the guild, so their time limit never acts on them, should they join again.
 * The log tells the ones a rule flagged.
 *
 * @param guildId - The guild.
 * @param user - Who left.
 */
export function leaveVerification(guildId: Snowflake, user: LogMessageOptions['author']): Promise<ReadonlyArray<VerificationMember>> {
	return withVerificationMemberLock(guildId, user.id, async () => {
		const rows = await leaveVerificationMember(container.prisma, guildId, user.id);
		if (rows.length === 0) {
			return rows;
		}

		container.logger.debug(`[Verification] ${user.id} left ${guildId} while they waited`);
		for (const row of rows) {
			await cancelVerificationTimeLimit(row);
		}
		const guild = rows.some((row) => row.flag !== null) ? await container.gatewayClient.guilds.resolve(guildId) : null;
		if (guild?.available) {
			const { settings } = await readVerificationConfig(guildId);
			sendVerificationLog(guild, settings.verificationLogChannel, user, { kind: 'Left' });
		}
		return rows;
	});
}
