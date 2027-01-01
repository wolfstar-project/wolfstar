import { cpus } from 'node:os';
import type {
	IncomingPayload,
	IncomingRunRegExpPayload,
	NoId,
	OutgoingNoContentPayload,
	OutgoingRegExpMatchPayload
} from '#lib/moderation/workers/types';
import { WorkerHandler } from '#lib/moderation/workers/WorkerHandler';

/**
 * The most threads started when `WORKER_COUNT` is unset. `cpus()` counts the CPUs of the host, which in a container can
 * be far more than the bot is given, and every thread holds its own memory.
 */
const MaximumDefaultWorkers = 2;

export class WorkerManager {
	public readonly workers: WorkerHandler[] = [];

	public constructor(count = Number(process.env.WORKER_COUNT ?? Math.min(cpus().length, MaximumDefaultWorkers))) {
		for (let i = 0; i < count; ++i) {
			this.workers.push(new WorkerHandler());
		}
	}

	/**
	 * Starts all workers.
	 */
	public async start() {
		await Promise.all(this.workers.map((worker) => worker.start()));
	}

	public send(data: NoId<IncomingRunRegExpPayload>, delay?: number | null): Promise<OutgoingNoContentPayload | OutgoingRegExpMatchPayload>;
	public send(data: NoId<IncomingPayload>, delay?: number | null) {
		return this.getIdealWorker().send(data, delay);
	}

	/**
	 * Destroys all workers.
	 */
	public async destroy() {
		await Promise.all(this.workers.map((worker) => worker.destroy()));
	}

	private getIdealWorker() {
		return this.workers.reduce((best, worker) => (best.remaining > worker.remaining ? worker : best));
	}
}

declare module '@sapphire/pieces' {
	interface Container {
		/**
		 * The pool of workers that run the regular expressions of the word filter off the main thread.
		 */
		workers: WorkerManager;
	}
}
