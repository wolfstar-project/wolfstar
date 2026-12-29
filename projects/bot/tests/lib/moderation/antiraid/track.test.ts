import { clearLocalAntiRaidCounters } from '#lib/moderation/antiraid/counter';
import { clearLocalAntiRaidModes, getAntiRaidMode } from '#lib/moderation/antiraid/mode';
import { readAntiRaidSettings } from '#lib/moderation/antiraid/store';
import { trackAntiRaidJoin } from '#lib/moderation/antiraid/track';
import { container } from '@wolfstar/http-framework';
import type { GuildMember } from '@wolfstar/plugin-gateway';
import type { AntiRaidSettings } from 'wolfstar-database';

vi.mock('#lib/moderation/antiraid/store', () => ({ readAntiRaidSettings: vi.fn() }));
vi.mock('#lib/moderation/antiraid/announce', () => ({
	announceAntiRaidStart: vi.fn(async () => undefined),
	scheduleAntiRaidEnd: vi.fn(async () => undefined)
}));

const baseSettings: AntiRaidSettings = {
	antiRaidEnabled: true,
	antiRaidThreshold: 3,
	antiRaidWindow: 30,
	antiRaidDuration: 900,
	antiRaidKickMembers: false,
	antiRaidNativeBlock: false,
	antiRaidLockdown: false,
	antiRaidRaiseVerification: false,
	antiRaidSlowmode: 0,
	antiRaidLogChannel: null,
	antiRaidAlertRole: null
};

const settings = (overrides: Partial<AntiRaidSettings> = {}): AntiRaidSettings => ({ ...baseSettings, ...overrides });

function member(id: string): GuildMember {
	return { guildId: '1', user: { id } } as GuildMember;
}

describe('trackAntiRaidJoin', () => {
	const original = container.redis;

	beforeEach(() => {
		container.redis = { status: 'end' } as never;
		Object.assign(container, { logger: { debug: vi.fn(), info: vi.fn(), error: vi.fn() } });
		clearLocalAntiRaidCounters();
		clearLocalAntiRaidModes();
		vi.mocked(readAntiRaidSettings).mockResolvedValue(settings());
	});

	afterEach(() => {
		container.redis = original;
	});

	test('GIVEN the module off THEN nothing is counted', async () => {
		vi.mocked(readAntiRaidSettings).mockResolvedValue(settings({ antiRaidEnabled: false }));
		for (const id of ['a', 'b', 'c', 'd']) {
			expect(await trackAntiRaidJoin(member(id), 0)).toEqual({ kind: 'None' });
		}
		expect(await getAntiRaidMode('1', 1)).toBeNull();
	});

	test('GIVEN joins past the threshold THEN raid mode starts with the one that crosses it, and holds the next ones', async () => {
		expect(await trackAntiRaidJoin(member('a'), 1000)).toEqual({ kind: 'None' });
		expect(await trackAntiRaidJoin(member('b'), 2000)).toEqual({ kind: 'None' });

		const crossing = await trackAntiRaidJoin(member('c'), 3000);
		expect(crossing).toMatchObject({ kind: 'RaidMode', mode: { startedAt: 3000, endsAt: 903_000, trigger: { kind: 'Automatic', joins: 3 } } });

		const after = await trackAntiRaidJoin(member('d'), 4000);
		expect(after).toMatchObject({ kind: 'RaidMode', mode: { startedAt: 3000 } });
	});

	test('GIVEN joins spread over more than the window THEN raid mode does not start', async () => {
		for (const [index, id] of ['a', 'b', 'c', 'd', 'e'].entries()) {
			expect(await trackAntiRaidJoin(member(id), index * 20_000)).toEqual({ kind: 'None' });
		}
	});
});
