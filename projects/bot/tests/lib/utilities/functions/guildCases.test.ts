import { ModerationManager } from '#lib/moderation/managers';
import { dispatchShardMessage, setShardMessageRelay } from '#lib/sharder/messages';
import { toModerationRow } from '#lib/moderation/managers/ModerationRecord';
import { cache } from '#utils/functions/guild';
import type { GuildUtilities } from '#utils/functions/guild';
import { TypeMetadata, TypeVariation } from '#utils/moderationConstants';
import { container } from '@wolfstar/http-framework';
import type { Guild } from '@wolfstar/plugin-gateway';
import { fetchModerationCaseData } from 'wolfstar-database';

vi.mock(import('wolfstar-database'), async (importOriginal) => ({
	...(await importOriginal()),
	clearModerationCaseData: vi.fn(),
	fetchModerationCaseData: vi.fn().mockResolvedValue(null),
	fetchModerationCasesData: vi.fn().mockResolvedValue(new Map())
}));

describe('the cases another process changed', () => {
	const guild = { id: '541738403230777351' } as Guild;
	const previous = { prisma: (container as any).prisma, redis: (container as any).redis, client: (container as any).client };
	let rows: Array<ReturnType<typeof toModerationRow>> = [];
	let manager: ModerationManager;

	function row(id: number, reason: string) {
		return toModerationRow({
			id,
			hash: `a${String(id).padStart(7, '0')}`,
			createdAt: Date.now(),
			duration: null,
			guildId: guild.id,
			moderatorId: '254360814063058944',
			userId: '266624760782258186',
			reason,
			type: TypeVariation.Warning,
			metadata: TypeMetadata.None
		});
	}

	beforeEach(() => {
		vi.mocked(fetchModerationCaseData).mockClear();
		rows = [row(1, 'old')];
		(container as any).redis = undefined;
		(container as any).client = { emit: vi.fn() };
		(container as any).prisma = {
			orm: {
				public: {
					Guild: { upsert: async () => null },
					ModerationAction: {
						create: async (data: ReturnType<typeof toModerationRow>) => rows.push(data),
						where: (filter: { id?: number }) => ({
							first: async () => rows.find((candidate) => candidate.id === filter.id) ?? null,
							all: async () => rows,
							updateAndCount: async () => 1,
							aggregate: async () => ({ count: rows.length, latest: rows.length })
						})
					}
				}
			}
		};
		manager = new ModerationManager(guild);
		cache.set(guild.id, { moderation: manager } as GuildUtilities);
	});

	afterEach(() => {
		cache.delete(guild.id);
		setShardMessageRelay(null);
		Object.assign(container, previous);
	});

	test('GIVEN a case that was read WHEN another process edits it THEN the new reason is read', async () => {
		await manager.fetch(1);
		rows = [row(1, 'new')];
		dispatchShardMessage({ type: 'moderationCasesUpdate', guildId: guild.id });

		const entry = await manager.fetch(1);
		expect(entry?.reason).toBe('new');
	});

	test('GIVEN every case was read WHEN another process adds one THEN it is listed', async () => {
		await manager.getCurrentId();
		await manager.fetch();
		rows = [row(1, 'old'), row(2, 'added')];
		dispatchShardMessage({ type: 'moderationCasesUpdate', guildId: guild.id });

		const entries = await manager.fetch();
		expect([...entries.keys()].toSorted()).toEqual([1, 2]);
	});

	test('GIVEN a case that is being read WHEN another process edits it THEN what was read before is not kept', async () => {
		const reading = Promise.withResolvers<null>();
		vi.mocked(fetchModerationCaseData).mockReturnValueOnce(reading.promise);
		const first = manager.fetch(1);
		await vi.waitFor(() => expect(fetchModerationCaseData).toHaveBeenCalled());

		rows = [row(1, 'new')];
		dispatchShardMessage({ type: 'moderationCasesUpdate', guildId: guild.id });
		reading.resolve(null);
		await first;

		const entry = await manager.fetch(1);
		expect(entry?.reason).toBe('new');
	});

	test('GIVEN a list that was read WHEN another process changes a case THEN the list keeps its entries', async () => {
		const entries = await manager.fetch();
		dispatchShardMessage({ type: 'moderationCasesUpdate', guildId: guild.id });

		expect(entries.size).toBe(1);
	});

	test('GIVEN cases that are forgotten again and again THEN one timer sweeps them', async () => {
		vi.useFakeTimers();
		try {
			for (let round = 0; round < 3; round++) {
				await manager.fetch(1);
				dispatchShardMessage({ type: 'moderationCasesUpdate', guildId: guild.id });
				vi.advanceTimersByTime(30_000);
			}

			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	test('GIVEN the channel was down THEN every case that was read is dropped', async () => {
		await manager.fetch(1);
		rows = [row(1, 'new')];
		dispatchShardMessage({ type: 'settingsInvalidateAll' });

		const entry = await manager.fetch(1);
		expect(entry?.reason).toBe('new');
	});

	test('GIVEN a case this process adds or edits THEN the others are told', async () => {
		const relay = vi.fn();
		setShardMessageRelay(relay);

		const entry = await manager.insert(
			manager.create({ type: TypeVariation.Warning, user: '266624760782258186', moderator: '254360814063058944' })
		);
		await manager.edit(entry, { reason: 'edited' });

		expect(relay.mock.calls).toEqual([
			[{ type: 'moderationCasesUpdate', guildId: guild.id }],
			[{ type: 'moderationCasesUpdate', guildId: guild.id }]
		]);
	});
});
