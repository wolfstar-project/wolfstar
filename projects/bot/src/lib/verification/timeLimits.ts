import { isOfCurrentStay, getCurrentStage, getVerificationDeadline, getVerificationFailureReason, isLetInByHand } from '#lib/verification/flow';
import { scheduleVerificationJob } from '#lib/verification/jobs';
import {
	beginVerificationLocked,
	failVerificationStageLocked,
	fetchCurrentVerificationRow,
	fetchVerificationGuildMember,
	isRecentJoin,
	resolveLetInByHand,
	settleVerificationLocked
} from '#lib/verification/members';
import type { VerificationStep } from '#lib/verification/members';
import { fetchGuildVerificationConfig, withVerificationMemberLock } from '#lib/verification/store';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import {
	fetchGuildIdsWithWaitingVerificationMembers,
	fetchLegacyVerificationPasses,
	fetchUncopiedVerificationMembers,
	fetchVerificationMember,
	fetchWaitingVerificationMembers,
	updateWaitingVerificationMember
} from 'wolfstar-database';
import type { LegacyVerificationPass, VerificationMember } from 'wolfstar-database';

/**
 * What the job of a row found:
 * - `Done`: the member no longer waits, or their stage has no time limit anymore.
 * - `Left`: the member left, or joined again: the row was marked as left.
 * - `Off`: the module is off, so nothing was done; the member still waits.
 * - `LetIn`: they were let in by hand, or had no stage left: they are verified.
 * - `Moved`: their stage was deleted or disabled, so they are on the next one.
 * - `Later`: the time limit was made longer since; a job is scheduled at the new deadline.
 * - `Failed`: they failed the stage.
 * - `Refused`: Discord refused what had to be done; the job throws to be tried again.
 */
export type VerificationTimeLimitOutcome = 'Done' | 'Left' | 'Off' | 'LetIn' | 'Moved' | 'Later' | 'Failed' | 'Refused';

/**
 * Fails a member whose time limit ran out, or does again what Discord refused, read again from their row under the lock:
 * an old job does nothing to a member who was verified, failed, was kicked, left or joined again.
 *
 * @remarks The configuration is read from the database, not the cache, since the job acts on a member: the stage, its
 * time limit and the switch may have changed since the job was made. The member is read from Discord, since the bot
 * does not see who leaves while it is offline.
 *
 * @param rowId - The row of the member.
 * @param runAt - When the job was scheduled to run, which is part of its ID.
 */
export async function runVerificationTimeLimit(rowId: string, runAt: number): Promise<VerificationTimeLimitOutcome> {
	const { orm } = container.prisma;
	const first = await fetchVerificationMember(orm, rowId);
	if (first === null || first.status !== 'Waiting') {
		return 'Done';
	}

	const { guildId, userId } = first;
	const guild = await container.gatewayClient.guilds.resolve(guildId);
	if (guild === null) {
		return 'Done';
	}

	return withVerificationMemberLock(guildId, userId, async () => {
		const row = await fetchVerificationMember(orm, rowId);
		if (row === null || row.status !== 'Waiting') {
			return 'Done';
		}

		const config = await fetchGuildVerificationConfig(guildId);
		const member = await fetchVerificationGuildMember(guildId, userId);
		if (member === null || !isOfCurrentStay(row, member.joinedTimestamp)) {
			return leaveRow(row);
		}

		// What is off removes nobody. The member is checked again when the module is switched on (`resumeVerification`):
		if (!config.settings.verificationEnabled) {
			return 'Off';
		}

		if (isLetInByHand(member.roles.ids, config.settings, row, config.stages)) {
			await resolveLetInByHand(member, config, row);
			return 'LetIn';
		}

		const stage = getCurrentStage(config.stages, row);
		if (stage === null || stage.id !== row.stageId) {
			const step = await settleVerificationLocked(member, config, row, { start: row.stageStartedAt !== null, retry: false });
			if (step.kind === 'Refused') {
				return 'Refused';
			}
			return step.kind === 'Done' ? 'LetIn' : 'Moved';
		}

		const reason = getVerificationFailureReason(stage, row, Date.now());
		if (reason === null) {
			const deadline = getVerificationDeadline(stage, row);
			if (deadline !== row.expiresAt) {
				await updateWaitingVerificationMember(container.prisma, row, { expiresAt: deadline });
			}
			if (deadline === null) {
				return 'Done';
			}
			// A job that ran a little early keeps its ID: the next one runs a millisecond later.
			await scheduleVerificationJob(row.id, deadline === runAt ? deadline + 1 : deadline);
			return 'Later';
		}

		const result = await failVerificationStageLocked(guild, config, stage, row, reason, { retry: false });
		return result === 'Stale' ? 'Done' : result;
	});
}

async function leaveRow(row: VerificationMember): Promise<VerificationTimeLimitOutcome> {
	const left = await updateWaitingVerificationMember(container.prisma, row, { state: { status: 'Left', resolution: null } });
	return left ? 'Left' : 'Done';
}

/**
 * How many members of a guild got their time limit again, and how many went on from a stage that is not there anymore.
 */
export interface VerificationSyncResult {
	readonly scheduled: number;
	readonly moved: number;
}

/**
 * Makes the stages of a guild, as they are saved now, apply to the members who wait: each gets a job at the deadline
 * their stage gives, so a limit made shorter, or added, acts at once, and one whose stage was deleted or disabled goes
 * on to the next stage, or is let in. Nothing is done while the module is off.
 *
 * @remarks Call it after every write of the stages, the panel's and the dashboard's. A member whose stage did not start
 * (it waits for Discord's onboarding, or for the button) has no time limit to schedule.
 *
 * @param guildId - The guild.
 * @param resumed - Whether the module was just switched on: what a member passed while it was off started no stage after
 * it, so theirs starts now, see {@linkcode moveVerificationMember}.
 */
export async function syncVerificationTimeLimits(guildId: Snowflake, resumed = false): Promise<VerificationSyncResult> {
	// The rows are read before the stages: a member starts a stage only once it exists, so the stage of every row read is
	// in the stages read after, unless it was deleted. Read the other way, a stage created in between would look deleted.
	const rows = await fetchWaitingVerificationMembers(container.prisma.orm, guildId);
	if (rows.length === 0) {
		return { scheduled: 0, moved: 0 };
	}

	const config = await fetchGuildVerificationConfig(guildId);
	if (!config.settings.verificationEnabled) {
		return { scheduled: 0, moved: 0 };
	}

	let scheduled = 0;
	let moved = 0;
	for (const row of rows) {
		try {
			const stage = getCurrentStage(config.stages, row);
			if (stage === null || stage.id !== row.stageId) {
				if ((await moveVerificationMember(row, resumed)) !== null) {
					moved++;
				}
				continue;
			}

			if (resumed && row.stageStartedAt === null) {
				const step = await moveVerificationMember(row, resumed);
				if (step !== null && 'row' in step && step.row.expiresAt !== null) {
					scheduled++;
				}
				continue;
			}

			const deadline = getVerificationDeadline(stage, row);
			if (deadline !== row.expiresAt) {
				await updateWaitingVerificationMember(container.prisma, row, { expiresAt: deadline });
			}
			if (deadline === null) {
				continue;
			}
			await scheduleVerificationJob(row.id, deadline);
			scheduled++;
		} catch (error) {
			// One member Discord refuses does not keep the others from their time limit:
			container.logger.error(`[Verification] Could not apply the stages of ${guildId} to the row ${row.id}:`, error);
		}
	}

	return { scheduled, moved };
}

/**
 * Brings a member whose stage is gone, or did not start, to the one they have to pass now, on the row and the stages as
 * they are then.
 *
 * @remarks A stage that did not start only starts when the module is switched on, for a flagged member or one who joined
 * less than a day ago. The others may have been in the guild for long (the migration copied some with nothing started),
 * and no time limit removes who was there before: theirs starts when they press the button.
 *
 * @param resumed - Whether the module was just switched on.
 * @returns Where the member is, `null` when they no longer waited.
 */
async function moveVerificationMember(
	{ id, guildId, userId }: VerificationMember,
	resumed: boolean
): Promise<VerificationStep | { kind: 'Left' } | null> {
	return withVerificationMemberLock(guildId, userId, async () => {
		const row = await fetchVerificationMember(container.prisma.orm, id);
		if (row === null || row.status !== 'Waiting') {
			return null;
		}

		const member = await fetchVerificationGuildMember(guildId, userId);
		if (member === null || !isOfCurrentStay(row, member.joinedTimestamp)) {
			await leaveRow(row);
			return { kind: 'Left' };
		}

		const config = await fetchGuildVerificationConfig(guildId);
		const start = row.stageStartedAt !== null || (resumed && (row.flag !== null || isRecentJoin(member)));
		return settleVerificationLocked(member, config, row, { start });
	});
}

/**
 * Applies the stages to the members who wait, and says what it did in the log: a failure is only logged, since what
 * called it is saved already, and a member who presses the button gets their time limit again.
 *
 * @param guildId - The guild.
 * @param why - What made it run, for the log.
 * @param resumed - Whether the module was just switched on.
 */
export async function applyVerificationStages(guildId: Snowflake, why: string, resumed = false): Promise<void> {
	try {
		const { scheduled, moved } = await syncVerificationTimeLimits(guildId, resumed);
		container.logger.debug(`[Verification] ${guildId}, ${why}: ${scheduled} time limits scheduled, ${moved} members moved`);
	} catch (error) {
		container.logger.error(`[Verification] Could not apply the stages of ${guildId} to the members who wait (${why}):`, error);
	}
}

/**
 * Gives the members who wait their time limit again when the module is switched on. A job that ran while it was off did
 * nothing and scheduled no other, see {@linkcode runVerificationTimeLimit}, so these members would otherwise wait with no
 * time limit until they press the button.
 *
 * @remarks Every write of the settings calls it, whatever wrote the switch: the panel, `/conf`, the settings menu or an
 * import. The dashboard's writes reach the bot by its notification instead.
 *
 * @param guildId - The guild whose settings were written.
 * @param previous - Whether the module was on before the write.
 * @param next - Whether the module is on after it.
 */
export async function resumeVerification(guildId: Snowflake, previous: boolean, next: boolean): Promise<void> {
	if (previous || !next) {
		return;
	}
	await applyVerificationStages(guildId, 'the module is on again', true);
}

/**
 * Gives every member who waits their time limit when the bot starts: a job may have been lost, and the rows copied from
 * the two old modules never had one.
 *
 * @param isOwnGuild - Whether this process has a guild, with the sharder on.
 */
export async function restoreVerificationTimeLimits(isOwnGuild: (guildId: Snowflake) => boolean): Promise<void> {
	const guildIds = await fetchGuildIdsWithWaitingVerificationMembers(container.prisma.orm);
	for (const guildId of guildIds) {
		if (isOwnGuild(guildId)) {
			await applyVerificationStages(guildId, 'the bot started');
		}
	}
}

/**
 * How far back the members who started to wait in the two old modules are looked for: only the ones of the last moments
 * of the bot of before were not copied.
 */
const UncopiedWindow = 86_400_000;

/**
 * Has the members the bot of before the merge held after the migration copied the others wait in the verification. They
 * have the pending role, and nothing else would let them in or remove them.
 *
 * @param isOwnGuild - Whether this process has a guild, with the sharder on.
 * @returns How many wait now.
 */
export async function carryUncopiedVerificationMembers(isOwnGuild: (guildId: Snowflake) => boolean): Promise<number> {
	const members = await fetchUncopiedVerificationMembers(container.prisma.orm, Date.now() - UncopiedWindow);
	let carried = 0;
	for (const { guildId, userId, flag } of members) {
		if (!isOwnGuild(guildId)) {
			continue;
		}

		try {
			const step = await withVerificationMemberLock(guildId, userId, async () => {
				const member = await fetchVerificationGuildMember(guildId, userId);
				return member === null ? null : beginVerificationLocked(member, await fetchGuildVerificationConfig(guildId), flag);
			});
			if (step !== null) {
				carried++;
			}
		} catch (error) {
			container.logger.error(`[Verification] Could not carry the member ${userId} of ${guildId}:`, error);
		}
	}
	return carried;
}

/**
 * Keeps what the members who wait passed on the bot of before the merge after the migration copied their rows: they would
 * have to pass it again, and the deadline of a stage they passed would remove them. Run it before
 * {@linkcode restoreVerificationTimeLimits}, which then moves each of them to the stage they have to pass now.
 *
 * @param isOwnGuild - Whether this process has a guild, with the sharder on.
 * @returns How many members passed something.
 */
export async function carryLegacyVerificationPasses(isOwnGuild: (guildId: Snowflake) => boolean): Promise<number> {
	const passes = (await fetchLegacyVerificationPasses(container.prisma.orm, Date.now() - UncopiedWindow)).filter(({ guildId }) =>
		isOwnGuild(guildId)
	);
	let carried = 0;
	for (const [guildId, ofGuild] of Map.groupBy(passes, (pass) => pass.guildId)) {
		const waiting = new Set((await fetchWaitingVerificationMembers(container.prisma.orm, guildId)).map((row) => row.userId));
		for (const [userId, ofMember] of Map.groupBy(ofGuild, (pass) => pass.userId)) {
			if (!waiting.has(userId)) {
				continue;
			}

			try {
				if (await carryPassesOfMember(guildId, userId, ofMember)) {
					carried++;
				}
			} catch (error) {
				container.logger.error(`[Verification] Could not carry what the member ${userId} of ${guildId} passed:`, error);
			}
		}
	}
	return carried;
}

function carryPassesOfMember(guildId: Snowflake, userId: Snowflake, passes: ReadonlyArray<LegacyVerificationPass>): Promise<boolean> {
	return withVerificationMemberLock(guildId, userId, async () => {
		const member = await fetchVerificationGuildMember(guildId, userId);
		const row = member === null ? null : await fetchCurrentVerificationRow(member, userId);
		if (member === null || row?.status !== 'Waiting') {
			return false;
		}

		const { stages } = await fetchGuildVerificationConfig(guildId);
		const passedStages = new Set(row.passedStages);
		for (const { stage, passedAt } of passes) {
			// The migration made the Trust stage of the checkpoint before this pass. One made since is another check:
			const stageId =
				stage.kind === 'Stage' ? stage.id : stages.find(({ challenge, createdAt }) => challenge === 'Trust' && createdAt <= passedAt)?.id;
			// What they passed before they left and joined again does not count:
			if (stageId !== undefined && passedAt >= (member.joinedTimestamp ?? 0)) {
				passedStages.add(stageId);
			}
		}
		return (
			passedStages.size > row.passedStages.length && updateWaitingVerificationMember(container.prisma, row, { passedStages: [...passedStages] })
		);
	});
}

/**
 * The tasks of the two modules the verification took the place of. Their jobs carry rows nothing reads anymore.
 */
const RetiredTasks: ReadonlySet<string> = new Set(['joinGuardCheckpointTimeout', 'onboardingTimeLimit']);

/**
 * Removes the jobs of the tasks that are gone, which would otherwise run for nothing.
 */
export async function removeRetiredVerificationJobs(): Promise<number> {
	const jobs = await container.tasks.list({ types: ['delayed'] });
	let removed = 0;
	for (const job of jobs) {
		if (!RetiredTasks.has(job.name) || job.id === undefined) {
			continue;
		}
		await container.tasks.delete(job.id);
		removed++;
	}
	return removed;
}
