import { clearLocalAntiRaidCounters, countAntiRaidJoin } from '#lib/moderation/antiraid/counter';
import { container } from '@wolfstar/http-framework';

describe('countAntiRaidJoin without Redis', () => {
	const original = container.redis;

	beforeEach(() => {
		container.redis = { status: 'end' } as never;
		clearLocalAntiRaidCounters();
	});

	afterEach(() => {
		container.redis = original;
	});

	test('GIVEN members who join within the window THEN each is counted once', async () => {
		expect(await countAntiRaidJoin('1', 'a', 30, 1000)).toBe(1);
		expect(await countAntiRaidJoin('1', 'b', 30, 2000)).toBe(2);
		expect(await countAntiRaidJoin('1', 'b', 30, 2500)).toBe(2);
		expect(await countAntiRaidJoin('1', 'c', 30, 3000)).toBe(3);
	});

	test('GIVEN a join older than the window THEN it is no longer counted', async () => {
		await countAntiRaidJoin('1', 'a', 10, 0);
		await countAntiRaidJoin('1', 'b', 10, 5000);
		expect(await countAntiRaidJoin('1', 'c', 10, 11_000)).toBe(2);
	});

	test('GIVEN two guilds THEN their joins are counted apart', async () => {
		await countAntiRaidJoin('1', 'a', 30, 0);
		expect(await countAntiRaidJoin('2', 'b', 30, 0)).toBe(1);
	});
});
