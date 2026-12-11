import { clearLocalAntiRaidModes, endAntiRaidMode, getAntiRaidMode, parseAntiRaidMode, startAntiRaidMode } from '#lib/moderation/antiraid/mode';
import { container } from '@wolfstar/http-framework';

describe('the raid mode without Redis', () => {
	const original = container.redis;
	const trigger = { kind: 'Automatic', joins: 12 } as const;

	beforeEach(() => {
		container.redis = { status: 'end' } as never;
		clearLocalAntiRaidModes();
	});

	afterEach(() => {
		container.redis = original;
	});

	test('GIVEN no raid mode THEN the guild is not in one', async () => {
		expect(await getAntiRaidMode('1', 0)).toBeNull();
	});

	test('GIVEN a raid mode started THEN it lasts its duration and is then over', async () => {
		const { mode, started } = await startAntiRaidMode('1', trigger, 900, 1000);
		expect(started).toBe(true);
		expect(mode).toEqual({ startedAt: 1000, endsAt: 901_000, trigger });

		expect(await getAntiRaidMode('1', 900_999)).toEqual(mode);
		expect(await getAntiRaidMode('1', 901_000)).toBeNull();
	});

	test('GIVEN a guild already in raid mode THEN starting it again joins the one in course', async () => {
		const first = await startAntiRaidMode('1', trigger, 900, 1000);
		const second = await startAntiRaidMode('1', { kind: 'Manual', moderatorId: '9' }, 60, 5000);
		expect(second).toEqual({ mode: first.mode, started: false });
	});

	test('GIVEN a raid mode that is over THEN a new one replaces it', async () => {
		await startAntiRaidMode('1', trigger, 10, 0);
		const { mode, started } = await startAntiRaidMode('1', trigger, 10, 20_000);
		expect(started).toBe(true);
		expect(mode.startedAt).toBe(20_000);
	});

	test('GIVEN a raid mode ended by hand THEN it is over and ending it again finds nothing', async () => {
		const { mode } = await startAntiRaidMode('1', trigger, 900, 0);
		expect(await endAntiRaidMode('1')).toEqual(mode);
		expect(await getAntiRaidMode('1', 1)).toBeNull();
		expect(await endAntiRaidMode('1')).toBeNull();
	});

	test('GIVEN the job of an old raid mode THEN it does not end a newer one', async () => {
		await startAntiRaidMode('1', trigger, 10, 0);
		const { mode } = await startAntiRaidMode('1', trigger, 900, 20_000);

		expect(await endAntiRaidMode('1', 0)).toBeNull();
		expect(await getAntiRaidMode('1', 21_000)).toEqual(mode);
		expect(await endAntiRaidMode('1', 20_000)).toEqual(mode);
	});
});

describe('parseAntiRaidMode', () => {
	test('GIVEN what a mode is stored as THEN it is read back', () => {
		const mode = { startedAt: 1, endsAt: 2, trigger: { kind: 'Manual', moderatorId: '9' } };
		expect(parseAntiRaidMode(JSON.stringify(mode))).toEqual(mode);
	});

	test.each<string | false | null | undefined>([
		null,
		false,
		undefined,
		'',
		'nope',
		'{}',
		'{"startedAt":1,"endsAt":2}',
		'{"startedAt":1,"endsAt":2,"trigger":{"kind":"Other"}}'
	])('GIVEN %j THEN it is not a mode', (value) => {
		expect(parseAntiRaidMode(value)).toBeNull();
	});
});
