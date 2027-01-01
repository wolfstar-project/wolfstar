import { createLocalWebsiteTarget, createWebsiteClient, createWebsiteListener } from '#lib/database/website';
import { fetchAppealRequestsToSweep, handleAppealRequest } from '#lib/moderation/appealRequests';
import { onShardMessage } from '#lib/sharder/messages';
import { fetchVerificationRequestsToSweep, handleVerificationRequest } from '#lib/verification/requests';
import { RequestQueue } from '#utils/requestQueue';
import { isGateway } from '#utils/worker';
import { EventGatewayListener, RegisterAsGatewayListener } from '@wolfstar/plugin-gateway';

/**
 * Starts what hears the website once the client is ready.
 *
 * @remarks
 *
 * - The requests of the verification and the appeals (`VerificationRequest`, `AppealRequest`) are handled by one process
 *   with a gateway: the only one, or with the sharder its first shard, which the shard manager hands them to.
 * - The connection that listens to the database (`createWebsiteListener`) is here only when the bot runs in one
 *   process: with the sharder it is in the shard manager, which tells every shard (`lib/sharder/manager.ts`).
 * - A worker has no gateway to act with, and does neither.
 */
@RegisterAsGatewayListener('clientReady', { once: true })
export class UserListener extends EventGatewayListener<'clientReady'> {
	public run() {
		const shard = this.container.shard ?? null;
		if (!isGateway() || (shard !== null && shard.id !== 0)) return;

		const { logger } = this.container;
		const verification = new RequestQueue({
			header: '[Verification]',
			handle: (requestId) => handleVerificationRequest(requestId),
			sweep: () => fetchVerificationRequestsToSweep(),
			logger
		});
		const appeals = new RequestQueue({
			header: '[Appeals]',
			handle: (requestId) => handleAppealRequest(requestId),
			sweep: () => fetchAppealRequestsToSweep(),
			logger
		});
		verification.start();
		appeals.start();

		if (shard !== null) {
			onShardMessage('verificationRequest', ({ requestId }) => void verification.enqueue(requestId));
			onShardMessage('appealRequest', ({ requestId }) => void appeals.enqueue(requestId));
			return;
		}

		const listener = createWebsiteListener(
			createLocalWebsiteTarget(
				(requestId) => verification.enqueue(requestId),
				(requestId) => appeals.enqueue(requestId)
			),
			{
				createClient: createWebsiteClient,
				logger
			}
		);
		listener.start();
		for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void listener.stop());
	}
}
