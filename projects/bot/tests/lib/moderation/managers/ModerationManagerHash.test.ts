import { ModerationManager } from '#lib/moderation/managers/ModerationManager';
import { toModerationRow } from '#lib/moderation/managers/ModerationRecord';
import { TypeMetadata, TypeVariation } from '#utils/moderationConstants';
import { container } from '@wolfstar/http-framework';
import type { Guild } from '@wolfstar/plugin-gateway';
import { CaseHashIndex, CaseHashPattern } from 'wolfstar-database';

vi.mock('wolfstar-database', async (importOriginal) => ({
	...(await importOriginal<typeof import('wolfstar-database')>()),
	clearModerationCaseData: vi.fn(),
	setModerationCaseData: vi.fn(),
	fetchModerationCaseData: vi.fn().mockResolvedValue(null),
	fetchModerationCasesData: vi.fn().mockResolvedValue(new Map())
}));

describe('the ID of a case', () => {
	const guild = { id: '541738403230777351' } as unknown as Guild;
	const userId = '266624760782258186';
	const moderatorId = '254360814063058944';
	const previous = { prisma: (container as any).prisma, redis: (container as any).redis, client: (container as any).client };

	let rows: ReturnType<typeof toModerationRow>[] = [];
	const create = vi.fn();
	const upsertGuild = vi.fn();
	const emit = vi.fn();

	function row(id: number, hash: string, guildId = guild.id) {
		return toModerationRow({
			id,
			hash,
			createdAt: Date.now(),
			duration: null,
			guildId,
			moderatorId,
			userId,
			reason: null,
			type: TypeVariation.Warning,
			metadata: TypeMetadata.None
		});
	}

	beforeEach(() => {
		rows = [];
		create.mockReset().mockImplementation(async (data: ReturnType<typeof toModerationRow>) => {
			rows.push(data);
			return data;
		});
		upsertGuild.mockReset();
		emit.mockReset();
		(container as any).redis = undefined;
		(container as any).client = { emit };
		(container as any).prisma = {
			orm: {
				public: {
					Guild: { upsert: upsertGuild },
					ModerationAction: {
						create,
						where: vi.fn((filter: { id?: number; hash?: string; guildId: bigint }) => ({
							first: async () =>
								rows.find(
									(candidate) =>
										candidate.guildId === filter.guildId &&
										(filter.id === undefined || candidate.id === filter.id) &&
										(filter.hash === undefined || candidate.hash === filter.hash)
								) ?? null,
							aggregate: async () => ({
								count: rows.length,
								latest: rows.reduce((latest, candidate) => Math.max(latest, candidate.id), 0) || null
							})
						}))
					}
				}
			}
		};
	});

	afterAll(() => {
		Object.assign(container, previous);
	});

	describe('fetchByHash', () => {
		test('GIVEN an ID of a case of the guild THEN the case is found, in any case', async () => {
			rows = [row(1, 'a1b2c3d4'), row(2, 'f0e1d2c3')];

			const entry = await new ModerationManager(guild).fetchByHash('F0E1D2C3');

			expect(entry?.id).toBe(2);
			expect(entry?.hash).toBe('f0e1d2c3');
		});

		test('GIVEN the ID of a case of another guild THEN it is not found', async () => {
			rows = [row(1, 'a1b2c3d4', '1')];

			await expect(new ModerationManager(guild).fetchByHash('a1b2c3d4')).resolves.toBeNull();
		});

		test('GIVEN an ID no case has THEN it is not found', async () => {
			await expect(new ModerationManager(guild).fetchByHash('a1b2c3d4')).resolves.toBeNull();
		});
	});

	describe('insert', () => {
		const manager = () => new ModerationManager(guild);
		const warning = (instance: ModerationManager) => instance.create({ type: TypeVariation.Warning, user: userId, moderator: moderatorId });

		test('GIVEN a new case THEN it is stored with an ID of the right shape and the next number', async () => {
			rows = [row(1, 'a1b2c3d4')];
			const instance = manager();

			const entry = await instance.insert(warning(instance));

			expect(entry.id).toBe(2);
			expect(entry.hash).toMatch(CaseHashPattern);
			expect(create).toHaveBeenCalledWith(expect.objectContaining({ id: 2, hash: entry.hash }));
		});

		test('GIVEN a guild with no row yet THEN its row is there before the case that references it is written', async () => {
			const guilds = new Set<bigint>();
			upsertGuild.mockImplementation(async ({ create: data }: { create: { id: bigint } }) => guilds.add(data.id));
			create.mockImplementation(async (data: ReturnType<typeof toModerationRow>) => {
				if (!guilds.has(data.guildId)) {
					throw new Error('violates foreign key constraint "ModerationAction_guild_id_fkey"');
				}

				rows.push(data);
			});
			const instance = manager();

			const entry = await instance.insert(warning(instance));

			expect(entry.id).toBe(1);
			expect(rows).toHaveLength(1);
		});

		test('GIVEN an ID another case has THEN another one is made and the case is still stored', async () => {
			const clash = Object.assign(new Error(`duplicate key value violates unique constraint "${CaseHashIndex}"`), { code: '23505' });
			create.mockRejectedValueOnce(clash);
			const instance = manager();

			const entry = await instance.insert(warning(instance));

			expect(create).toHaveBeenCalledTimes(2);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.hash).toBe(entry.hash);
		});

		test('GIVEN a write that fails for another reason THEN it is not tried again', async () => {
			create.mockRejectedValueOnce(new Error('connection lost'));
			const instance = manager();

			await expect(instance.insert(warning(instance))).rejects.toThrow('connection lost');
			expect(create).toHaveBeenCalledTimes(1);
		});

		test('GIVEN an ID that clashes every time THEN it gives up with the error of the database', async () => {
			create.mockRejectedValue(
				Object.assign(new Error(`duplicate key value violates unique constraint "${CaseHashIndex}"`), { code: '23505' })
			);
			const instance = manager();

			await expect(instance.insert(warning(instance))).rejects.toThrow('duplicate key');
			expect(create).toHaveBeenCalledTimes(5);
		});
	});
});
