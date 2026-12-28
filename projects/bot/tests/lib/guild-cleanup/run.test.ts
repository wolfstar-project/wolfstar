import { dropGuildCaches, forgetGuild, forgetGuildLogWebhooks } from '#lib/guild-cleanup/forget';
import { runGuildCleanup } from '#lib/guild-cleanup/run';
import { UserListener as GuildCreateListener } from '#root/listeners/guilds/guildCreateKeepData';
import { UserListener as GuildDeleteListener } from '#root/listeners/guilds/rawGuildDelete';
import { DiscordAPIError, HTTPError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import type { Guild } from '@wolfstar/plugin-gateway';
import type { DeletedGuildData, GuildRemoval } from 'wolfstar-database';

const store = vi.hoisted(() => ({ removals: new Map<string, number>(), stored: new Set<string>() }));

vi.mock('#lib/guild-cleanup/forget', () => ({
	dropGuildCaches: vi.fn(),
	forgetGuild: vi.fn(async (_guildId: string, _data: DeletedGuildData, assertRemoved: () => Promise<void>) => assertRemoved()),
	forgetGuildLogWebhooks: vi.fn(async () => undefined)
}));
// The storage has its own tests, this one keeps the removals and the guilds with data in memory:
vi.mock('wolfstar-database', async (importOriginal) => ({
	...(await importOriginal<object>()),
	recordGuildRemoval: async (_orm: unknown, guildId: string, removedAt = Date.now()) => void store.removals.set(guildId, removedAt),
	recordMissedGuildRemoval: async (_orm: unknown, guildId: string, foundAt: number) =>
		void store.removals.set(guildId, store.removals.get(guildId) ?? foundAt),
	forgetGuildRemoval: async (_orm: unknown, guildId: string) => store.removals.delete(guildId),
	fetchGuildRemovals: async (): Promise<Array<GuildRemoval>> => [...store.removals].map(([guildId, removedAt]) => ({ guildId, removedAt })),
	fetchStoredGuildIds: async () => [...store.stored],
	fetchGuildData: async () => null,
	deleteGuildData: async (_db: unknown, guildId: string, before: number, beforeCommit: (data: DeletedGuildData) => Promise<void>) => {
		if (!((store.removals.get(guildId) ?? Infinity) < before)) {
			return false;
		}
		await beforeCommit({ temporaryCaseIds: [] });
		store.removals.delete(guildId);
		store.stored.delete(guildId);
		return true;
	}
}));

const Day = 86_400_000;
const Now = Date.parse('2026-12-23T05:00:00.000Z');
const guildId = '254360814063058944';

const unknownGuild = new DiscordAPIError({ code: 10_004, message: 'Unknown Guild' }, 10_004, 404, 'GET', '', {});
const missingAccess = new DiscordAPIError({ code: 50_001, message: 'Missing Access' }, 50_001, 403, 'GET', '', {});
const unauthorized = new DiscordAPIError({ code: 0, message: '401: Unauthorized' }, 0, 401, 'GET', '', {});
const outage = new HTTPError(503, 'Service Unavailable', 'GET', '', {});

/** The guilds the bot is in, as Discord lists them and as the gateway cached them. */
let listed: Array<string>;
let cached: Array<string>;
const getGuild = vi.fn<(guildId: string) => Promise<object>>();
const getGuilds = vi.fn(async ({ after = '0' }: { after?: string }) =>
	listed
		.filter((id) => BigInt(id) > BigInt(after))
		.slice(0, 200)
		.map((id) => ({ id }))
);

function addGuild(id: string, removedDaysAgo?: number) {
	store.stored.add(id);
	if (removedDaysAgo !== undefined) {
		store.removals.set(id, Now - removedDaysAgo * Day);
	}
}

function addDueGuilds(count: number) {
	for (let index = 0; index < count; index++) {
		addGuild(String(BigInt(guildId) + BigInt(index)), 31);
	}
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv('GUILD_CLEANUP_CONFIRM_RECORDED_BEFORE', '');
	store.removals.clear();
	store.stored.clear();
	listed = [];
	cached = [];
	getGuild.mockImplementation(async (id) => {
		if (listed.includes(id)) {
			return { id };
		}
		throw unknownGuild;
	});
	Object.assign(container, {
		gatewayClient: {
			api: { users: { getGuilds }, guilds: { get: getGuild } },
			guilds: { cache: { has: async (id: string) => cached.includes(id) } }
		},
		logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
		prisma: { orm: {} }
	});
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe('runGuildCleanup', () => {
	test('GIVEN a guild removed 31 days ago THEN its data is deleted once Discord confirms', async () => {
		addGuild(guildId, 31);

		await runGuildCleanup(Now);
		expect(new Set(getGuild.mock.calls.flat())).toEqual(new Set([guildId]));
		expect(store.stored).toEqual(new Set());
		expect(forgetGuildLogWebhooks).toHaveBeenCalledExactlyOnceWith(guildId, null);
		expect(forgetGuild).toHaveBeenCalledExactlyOnceWith(guildId, { temporaryCaseIds: [] }, expect.any(Function));
		expect(dropGuildCaches).toHaveBeenCalledExactlyOnceWith(guildId);
	});

	test('GIVEN Discord answers Missing Access for a guild the bot left THEN its data is deleted', async () => {
		addGuild(guildId, 31);
		getGuild.mockRejectedValueOnce(missingAccess);

		await runGuildCleanup(Now);
		expect(store.stored).toEqual(new Set());
		expect(dropGuildCaches).toHaveBeenCalledExactlyOnceWith(guildId);
	});

	test('GIVEN Missing Access for a guild the gateway still knows THEN its data stays', async () => {
		addGuild(guildId, 31);
		cached = [guildId];
		getGuild.mockRejectedValue(missingAccess);

		await runGuildCleanup(Now);
		expect(store.stored).toEqual(new Set([guildId]));
		expect(forgetGuild).not.toHaveBeenCalled();
	});

	test.each([
		['the webhooks', forgetGuildLogWebhooks],
		['the jobs and what Redis keeps', forgetGuild]
	])('GIVEN %s of a guild cannot be forgotten THEN its data stays, and the next run finishes both', async (_, forget) => {
		addGuild(guildId, 31);
		vi.mocked(forget).mockRejectedValueOnce(new Error('Connection is closed.'));

		await runGuildCleanup(Now);
		expect(store.stored).toEqual(new Set([guildId]));
		expect(store.removals.get(guildId)).toBe(Now - 31 * Day);
		expect(dropGuildCaches).not.toHaveBeenCalled();
		expect(container.logger.error).toHaveBeenCalledOnce();

		await runGuildCleanup(Now + Day);
		expect(forget).toHaveBeenCalledTimes(2);
		expect(store.stored).toEqual(new Set());
		expect(dropGuildCaches).toHaveBeenCalledExactlyOnceWith(guildId);
	});

	test('GIVEN a guild removed 29 days ago THEN its data stays, and so does its date', async () => {
		addGuild(guildId, 29);

		await runGuildCleanup(Now);
		expect(store.stored).toEqual(new Set([guildId]));
		expect(store.removals.get(guildId)).toBe(Now - 29 * Day);
	});

	test('GIVEN a guild the bot left while it was down THEN its 30 days start at the first run that finds out', async () => {
		addGuild(guildId);

		await runGuildCleanup(Now);
		expect(store.removals.get(guildId)).toBe(Now);
		await runGuildCleanup(Now + 30 * Day);
		expect(store.stored).toEqual(new Set([guildId]));
		await runGuildCleanup(Now + 31 * Day);
		expect(store.stored).toEqual(new Set());
	});

	test('GIVEN a guild the bot is in again, on any page of the list, THEN its removal is forgotten', async () => {
		listed = Array.from({ length: 401 }, (_, index) => String(BigInt(guildId) + BigInt(index)));
		const last = listed[400];
		addGuild(last, 31);

		await runGuildCleanup(Now);
		expect(store.removals.size).toBe(0);
		expect(store.stored).toEqual(new Set([last]));
	});

	test('GIVEN a guild that is unavailable, so only the gateway knows it, THEN it is not removed', async () => {
		addGuild(guildId);
		cached = [guildId];

		await runGuildCleanup(Now);
		expect(store.removals.size).toBe(0);
	});

	test('GIVEN a guild the bot joins after the list was read THEN the last check keeps its data', async () => {
		addGuild(guildId, 31);
		getGuild.mockResolvedValueOnce({ id: guildId });

		await runGuildCleanup(Now);
		expect(store.stored).toEqual(new Set([guildId]));
		expect(store.removals.size).toBe(0);
	});

	test('GIVEN the bot is invited back while the webhooks go THEN its data and what Redis keeps of it stay', async () => {
		addGuild(guildId, 31);
		vi.mocked(forgetGuildLogWebhooks).mockImplementationOnce(async () => void listed.push(guildId));

		await runGuildCleanup(Now);
		expect(store.stored).toEqual(new Set([guildId]));
		expect(store.removals.size).toBe(0);
		expect(forgetGuild).not.toHaveBeenCalled();
		expect(dropGuildCaches).not.toHaveBeenCalled();
		expect(container.logger.error).not.toHaveBeenCalled();
	});

	test('GIVEN the bot is invited back while Redis is cleaned up THEN its data stays', async () => {
		addGuild(guildId, 31);
		vi.mocked(forgetGuild).mockImplementationOnce(async (_guildId, _data, assertRemoved) => {
			listed.push(guildId);
			await assertRemoved();
		});

		await runGuildCleanup(Now);
		expect(store.stored).toEqual(new Set([guildId]));
		expect(store.removals.size).toBe(0);
		expect(dropGuildCaches).not.toHaveBeenCalled();
		expect(container.logger.error).not.toHaveBeenCalled();
	});

	test('GIVEN Discord does not answer right before the deletion is final THEN the data and the removal stay', async () => {
		addGuild(guildId, 31);
		vi.mocked(forgetGuild).mockImplementationOnce(async (_guildId, _data, assertRemoved) => {
			getGuild.mockRejectedValueOnce(outage);
			await assertRemoved();
		});

		await runGuildCleanup(Now);
		expect(store.stored).toEqual(new Set([guildId]));
		expect(store.removals.get(guildId)).toBe(Now - 31 * Day);
	});

	test.each([
		['an outage', outage],
		['an answer that does not say', unauthorized],
		['no answer', new Error('ECONNRESET')]
	])('GIVEN %s to the last check THEN the data stays, the next guild goes on and the next run tries again', async (_, error) => {
		const other = '254360814063058945';
		addGuild(guildId, 31);
		addGuild(other, 31);
		getGuild.mockRejectedValueOnce(error);

		await runGuildCleanup(Now);
		expect(store.stored).toEqual(new Set([guildId]));
		expect(container.logger.error).toHaveBeenCalledOnce();
		await runGuildCleanup(Now + Day);
		expect(store.stored).toEqual(new Set());
	});

	test('GIVEN Discord does not list the guilds of the bot THEN nothing is recorded nor deleted', async () => {
		addGuild(guildId, 31);
		addGuild('254360814063058945');
		getGuilds.mockRejectedValueOnce(outage);

		await expect(runGuildCleanup(Now)).rejects.toBe(outage);
		expect(store.stored.size).toBe(2);
		expect(store.removals.size).toBe(1);
	});

	test('GIVEN 100 guilds due at once THEN they are deleted', async () => {
		addDueGuilds(100);

		await runGuildCleanup(Now);
		expect(store.stored.size).toBe(0);
	});

	test('GIVEN 101 guilds due at once THEN none is deleted, until the date of the error confirms them', async () => {
		addDueGuilds(101);

		const error = await runGuildCleanup(Now).catch((error_: Error) => error_);
		expect(error).toBeInstanceOf(Error);
		expect(getGuild).not.toHaveBeenCalled();
		expect(store.stored.size).toBe(101);

		const [, date] = /GUILD_CLEANUP_CONFIRM_RECORDED_BEFORE to (\S+)\.$/.exec((error as Error).message)!;
		vi.stubEnv('GUILD_CLEANUP_CONFIRM_RECORDED_BEFORE', date);
		await runGuildCleanup(Now);
		expect(store.stored.size).toBe(0);
	});

	test('GIVEN a confirmation older than the removals THEN it does not confirm them', async () => {
		addDueGuilds(101);
		vi.stubEnv('GUILD_CLEANUP_CONFIRM_RECORDED_BEFORE', new Date(Now - 32 * Day).toISOString());

		await expect(runGuildCleanup(Now)).rejects.toThrow('101 are due at once');
		expect(store.stored.size).toBe(101);
	});

	test.each(['yes', new Date(Now).toISOString()])('GIVEN the confirmation %s THEN nothing is deleted', async (value) => {
		addGuild(guildId, 31);
		vi.stubEnv('GUILD_CLEANUP_CONFIRM_RECORDED_BEFORE', value);

		await expect(runGuildCleanup(Now)).rejects.toThrow('must be a date at least 30 days old');
		expect(store.stored.size).toBe(1);
	});

	test('GIVEN Discord refuses every guild THEN the run stops after 100 failures', async () => {
		addDueGuilds(150);
		vi.stubEnv('GUILD_CLEANUP_CONFIRM_RECORDED_BEFORE', new Date(Now - 30 * Day).toISOString());
		getGuild.mockRejectedValue(unauthorized);

		await expect(runGuildCleanup(Now)).rejects.toThrow('stopped after 100 failures');
		expect(getGuild).toHaveBeenCalledTimes(100);
		expect(store.stored.size).toBe(150);
	});
});

describe('the listeners that record the removals', () => {
	// The listeners are run on their prototype, which reads the container every piece reads:
	const onDelete = Object.create(GuildDeleteListener.prototype) as GuildDeleteListener;
	const onCreate = Object.create(GuildCreateListener.prototype) as GuildCreateListener;

	test('GIVEN the bot is removed THEN the date is recorded, over an older one', async () => {
		addGuild(guildId, 31);
		const start = Date.now();

		await onDelete.run(null, { id: guildId });
		expect(store.removals.get(guildId)).toBeGreaterThanOrEqual(start);
	});

	test('GIVEN an outage THEN no removal is recorded', async () => {
		await onDelete.run(null, { id: guildId, unavailable: true });
		expect(store.removals.size).toBe(0);
	});

	test('GIVEN the bot is invited back THEN the removal is forgotten', async () => {
		addGuild(guildId, 31);

		await onCreate.run({ id: guildId } as Guild);
		expect(store.removals.size).toBe(0);
	});
});
