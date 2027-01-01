import { runVerificationTimeLimit } from '#lib/verification/timeLimits';
import { ScheduledTask } from '@wolfstar/plugin-scheduled-tasks';

export interface VerificationTimeLimitPayload {
	/**
	 * The row of the member: where they are is read again from it.
	 */
	memberRowId: string;

	/**
	 * When the job was scheduled to run, in milliseconds since the epoch, which is part of its ID.
	 */
	runAt: number;
}

/**
 * Fails a member whose time limit in a stage of the verification ran out, or does again what Discord refused, see
 * `runVerificationTimeLimit`: an old job does nothing to a member who passed, failed, left or joined again. What
 * Discord refuses is tried again, the job throws.
 */
export class UserTask extends ScheduledTask<'verificationTimeLimit'> {
	public constructor(context: ScheduledTask.LoaderContext) {
		super(context, { waitForReady: true });
	}

	public override async run({ memberRowId, runAt }: VerificationTimeLimitPayload) {
		const outcome = await runVerificationTimeLimit(memberRowId, runAt);
		this.container.logger.debug(`[Verification] The job of the row ${memberRowId}: ${outcome}`);
		// The member still waits, and only this job fails them: it is tried again later (`scheduleVerificationJob`).
		if (outcome === 'Refused') {
			throw new Error(`Discord refused what had to be done to the member of the row ${memberRowId}.`);
		}
		return null;
	}
}

declare module '@wolfstar/plugin-scheduled-tasks' {
	interface ScheduledTasks {
		verificationTimeLimit: VerificationTimeLimitPayload;
	}
}
