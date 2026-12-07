import { claimPendingAntiNukeIncident, hasUnresolvedAntiNukeIncident, releasePendingAntiNukeIncident } from '#lib/moderation/antinuke/incidents';
import { container } from '@wolfstar/http-framework';

describe('the Anti-Nuke role guard', () => {
	const originalPrisma = container.prisma;
	const originalRedis = container.redis;
	const first = vi.fn<() => Promise<object | null>>();
	const where = vi.fn(() => ({ first }));

	beforeEach(() => {
		first.mockReset().mockResolvedValue(null);
		where.mockClear();
		container.prisma = { orm: { public: { AntiNukeIncident: { where } } } } as never;
		container.redis = { status: 'connecting' } as never;
	});

	afterEach(() => {
		container.prisma = originalPrisma;
		container.redis = originalRedis;
	});

	test('GIVEN punishment has started but no incident exists yet THEN roles still cannot be added', async () => {
		const token = (await claimPendingAntiNukeIncident('1', '2', 'Roles'))!;
		try {
			expect(await hasUnresolvedAntiNukeIncident('1', '2')).toBe(true);
			expect(where).not.toHaveBeenCalled();
			expect(await hasUnresolvedAntiNukeIncident('1', '3')).toBe(false);
		} finally {
			await releasePendingAntiNukeIncident('1', '2', 'Roles', token);
		}

		first.mockResolvedValueOnce({ id: 'incident' });
		expect(await hasUnresolvedAntiNukeIncident('1', '2')).toBe(true);
		expect(where).toHaveBeenLastCalledWith({ guildId: 1n, executorId: 2n, resolution: null });
		expect(await hasUnresolvedAntiNukeIncident('1', '2')).toBe(false);
	});

	test('GIVEN a pending incident on another worker THEN its shared Redis marker blocks role additions', async () => {
		const exists = vi.fn((...keys: string[]) => Promise.resolve(Number(keys.includes('wolfstar:claims:antinuke-pending:1:2:Roles'))));
		container.redis = { status: 'ready', exists } as never;

		expect(await hasUnresolvedAntiNukeIncident('1', '2')).toBe(true);
		expect(where).not.toHaveBeenCalled();
		expect(await hasUnresolvedAntiNukeIncident('1', '3')).toBe(false);
	});
});
