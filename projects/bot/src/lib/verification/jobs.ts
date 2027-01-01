import { container } from '@wolfstar/http-framework';
import type { VerificationMember } from 'wolfstar-database';

/**
 * How many times the job of a row is tried when Discord refuses what it does (the bot lost a permission), and how long
 * the first retry waits, doubled after each: about five hours in all, the log telling each failure.
 */
const JobAttempts = 6;
const JobRetryDelay = 600_000;

/**
 * The ID of the job that checks the row of a member at a moment: when their time limit runs out, or when something
 * Discord refused is tried again.
 *
 * @remarks The moment is part of the ID. BullMQ ignores a new job whose ID is taken, also by the job that runs now, so
 * a job that moves the deadline needs an ID of its own. The same row and moment give the same ID, so a job scheduled
 * twice is one job.
 *
 * @param rowId - The row of the member.
 * @param runAt - When the job runs, in milliseconds since the epoch.
 */
export function getVerificationTimeLimitTaskId(rowId: string, runAt: number) {
	return `verification-${rowId}-${runAt}`;
}

/**
 * Schedules the check of the row of a member, see the `verificationTimeLimit` task.
 *
 * @param rowId - The row of the member.
 * @param runAt - When the job runs, in milliseconds since the epoch.
 * @param jobId - The ID of the job, the one of the moment by default.
 */
export async function scheduleVerificationJob(rowId: string, runAt: number, jobId = getVerificationTimeLimitTaskId(rowId, runAt)) {
	await container.tasks.create(
		{ name: 'verificationTimeLimit', payload: { memberRowId: rowId, runAt } },
		{
			repeated: false,
			delay: Math.max(runAt - Date.now(), 0),
			customJobOptions: {
				jobId,
				// What Discord refused leaves the member waiting, so the job throws and is tried again:
				attempts: JobAttempts,
				backoff: { type: 'exponential', delay: JobRetryDelay },
				removeOnComplete: true,
				removeOnFail: true
			}
		}
	);
}

/**
 * Schedules the check of a row whose failure action, or whose roles, Discord refused, outside of a job.
 *
 * @remarks A row has one such job at most, whatever the moment: its member may press the button again and again, and each
 * job is tried {@linkcode JobAttempts} times.
 */
export function scheduleVerificationRetry(rowId: string) {
	return scheduleVerificationJob(rowId, Date.now() + JobRetryDelay, `verification-${rowId}-retry`);
}

/**
 * Schedules the time limit of a member who waits. They can still pass the stage without it, and it is scheduled again
 * when they press the button, when the stages are written and when the bot starts, so a failure is logged and not thrown.
 */
export async function ensureVerificationTimeLimit(row: Pick<VerificationMember, 'id' | 'expiresAt'>) {
	if (row.expiresAt === null) {
		return;
	}

	try {
		await scheduleVerificationJob(row.id, row.expiresAt);
	} catch (error) {
		container.logger.error(`[Verification] Could not schedule the time limit of the row ${row.id}:`, error);
	}
}

/**
 * Removes the time limit of a stage a member no longer waits on. The job does nothing for such a row anyway, so one that
 * cannot be removed only runs for nothing: the failure is logged and not thrown.
 */
export async function cancelVerificationTimeLimit(row: Pick<VerificationMember, 'id' | 'expiresAt'>) {
	if (row.expiresAt === null) {
		return;
	}

	try {
		await container.tasks.delete(getVerificationTimeLimitTaskId(row.id, row.expiresAt));
	} catch (error) {
		container.logger.debug(`[Verification] Could not remove the time limit of the row ${row.id}:`, error);
	}
}
