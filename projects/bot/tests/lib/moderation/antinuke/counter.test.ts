import { clearLocalAntiNukeCounters, countAntiNukeActions, readAntiNukeRecentEntries } from '#lib/moderation/antinuke/counter';
import { container } from '@wolfstar/http-framework';

const entry = (id: string, at: number) => ({ id, action: 12, targetId: id, targetName: null, at });

describe('countAntiNukeActions without Redis', () => {
	const original = container.redis;

	beforeEach(() => {
		container.redis = { status: 'end' } as never;
		clearLocalAntiNukeCounters();
	});

	afterEach(() => {
		container.redis = original;
	});

	test('GIVEN actions within the window THEN each is counted once, and a repeated one is not', async () => {
		expect(await countAntiNukeActions('1', '2', 'Channels', { id: 'a', weight: 1, entry: entry('a', 1000) }, 60, 1000)).toEqual({
			count: 1,
			added: true
		});
		expect(await countAntiNukeActions('1', '2', 'Channels', { id: 'b', weight: 1, entry: entry('b', 2000) }, 60, 2000)).toEqual({
			count: 2,
			added: true
		});
		expect(await countAntiNukeActions('1', '2', 'Channels', { id: 'b', weight: 1, entry: entry('b', 2500) }, 60, 2500)).toEqual({
			count: 2,
			added: false
		});
		expect(await readAntiNukeRecentEntries('1', '2', 'Channels', 60, 3000)).toEqual([entry('a', 1000), entry('b', 2000)]);
	});

	test('GIVEN an action older than the window THEN it is no longer counted', async () => {
		await countAntiNukeActions('1', '2', 'Roles', { id: 'a', weight: 1, entry: entry('a', 0) }, 10, 0);
		expect(await countAntiNukeActions('1', '2', 'Roles', { id: 'b', weight: 1, entry: entry('b', 11_000) }, 10, 11_000)).toEqual({
			count: 1,
			added: true
		});
		expect(await readAntiNukeRecentEntries('1', '2', 'Roles', 10, 11_000)).toEqual([entry('b', 11_000)]);
	});

	test('GIVEN an entry that stands for many actions THEN it counts for each, up to a hundred', async () => {
		expect(await countAntiNukeActions('1', '2', 'Members', { id: 'p', weight: 12, entry: entry('p', 0) }, 60, 0)).toEqual({
			count: 12,
			added: true
		});
		expect(await countAntiNukeActions('1', '3', 'Members', { id: 'q', weight: 5000, entry: entry('q', 0) }, 60, 0)).toEqual({
			count: 100,
			added: true
		});
	});

	test('GIVEN two executors or two categories THEN they are counted apart', async () => {
		await countAntiNukeActions('1', '2', 'Channels', { id: 'a', weight: 1, entry: entry('a', 0) }, 60, 0);
		expect(await countAntiNukeActions('1', '3', 'Channels', { id: 'b', weight: 1, entry: entry('b', 0) }, 60, 0)).toEqual({
			count: 1,
			added: true
		});
		expect(await countAntiNukeActions('1', '2', 'Roles', { id: 'c', weight: 1, entry: entry('c', 0) }, 60, 0)).toEqual({ count: 1, added: true });
	});
});
