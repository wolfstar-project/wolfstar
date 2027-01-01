import { WorkerManager } from '#lib/moderation/workers';

vi.mock(import('node:os'), async (importOriginal) => {
	const original = await importOriginal();
	return { ...original, cpus: () => Array.from({ length: 32 }, () => original.cpus()[0]) };
});

describe('WorkerManager defaults', () => {
	let manager: WorkerManager;

	afterEach(async () => {
		await manager.destroy();
		vi.unstubAllEnvs();
	});

	test('GIVEN no WORKER_COUNT on a host with many CPUs THEN starts two threads', () => {
		vi.stubEnv('WORKER_COUNT', undefined);
		manager = new WorkerManager();

		expect(manager.workers).toHaveLength(2);
	});

	test('GIVEN WORKER_COUNT THEN it is not capped', () => {
		vi.stubEnv('WORKER_COUNT', '3');
		manager = new WorkerManager();

		expect(manager.workers).toHaveLength(3);
	});
});
