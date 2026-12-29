import type { GuildErrorReport } from '#lib/guild-errors/entries';
import { clearGuildErrors, clearLocalGuildErrors, fetchGuildErrors, recordGuildError } from '#lib/guild-errors/store';
import { container } from '@wolfstar/http-framework';

const report = (channelId: string): GuildErrorReport => ({
	source: { _tag: 'Log', key: 'logsMemberAdd' },
	cause: { _tag: 'ChannelDeleted' },
	channelId
});

describe('guild error log without Redis', () => {
	const original = container.redis;

	beforeEach(() => {
		container.redis = { status: 'end' } as never;
		clearLocalGuildErrors();
	});

	afterEach(() => {
		container.redis = original;
	});

	test('GIVEN failures of two guilds THEN each guild reads only its own', async () => {
		await recordGuildError('1', report('a'), 1000);
		await recordGuildError('2', report('b'), 1000);
		expect((await fetchGuildErrors('1', 1000)).map((entry) => entry.channelId)).toEqual(['a']);
	});

	test('GIVEN one failure removed THEN the others stay', async () => {
		await recordGuildError('1', report('a'), 1000);
		await recordGuildError('1', report('b'), 2000);
		const [latest] = await fetchGuildErrors('1', 2000);
		await clearGuildErrors('1', latest.id);
		expect((await fetchGuildErrors('1', 2000)).map((entry) => entry.channelId)).toEqual(['a']);
	});

	test('GIVEN the log emptied THEN nothing is read', async () => {
		await recordGuildError('1', report('a'), 1000);
		await clearGuildErrors('1');
		expect(await fetchGuildErrors('1', 1000)).toEqual([]);
	});
});
