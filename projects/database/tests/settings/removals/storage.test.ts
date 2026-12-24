import contract from '../../../src/generated/prisma/contract.json' with { type: 'json' };
import type { Database } from '../../../src/index.js';
import { deleteGuildData } from '../../../src/settings/removals/storage.js';

const Guild = '254360814063058944';
const OtherGuild = '254360814063058945';
const Day = 86_400_000;
const Now = Date.parse('2026-12-23T12:00:00.000Z');

type TableName = 'GuildRemoval' | 'ModerationAction' | 'StickyRole' | 'CommandLog' | 'Guild';
interface Row {
	id?: bigint | number;
	guildId?: bigint;
	removedAt?: string;
	duration?: number;
}
type Test = (row: Row) => boolean;

/** What the callback of a `where` is given to compare a column. */
interface Columns {
	removedAt: { lt: (value: string) => Test };
	duration: { gt: (value: number) => Test };
}

type State = Record<TableName, Array<Row>>;

/**
 * A database that keeps the tables in memory, refuses to delete a guild its cases or sticky roles reference, and undoes a
 * transaction that throws, as PostgreSQL does.
 */
function createDatabase(state: State) {
	const query = (name: TableName, matches: Test) => ({
		where: (criteria: Row | ((row: Columns) => Test)) => {
			const next =
				typeof criteria === 'function'
					? criteria(columns)
					: (row: Row) => Object.entries(criteria).every(([key, value]) => row[key as keyof Row] === value);
			return query(name, (row) => matches(row) && next(row));
		},
		select: (key: keyof Row) => ({ all: async () => state[name].filter(matches).map((row) => ({ [key]: row[key] })) }),
		deleteAndCount: async () => {
			const deleted = state[name].filter(matches);
			for (const { id } of name === 'Guild' ? deleted : []) {
				const blocked = [...state.ModerationAction, ...state.StickyRole].some((row) => row.guildId === id);
				if (blocked) {
					throw new Error('violates foreign key constraint');
				}
			}

			state[name] = state[name].filter((row) => !matches(row));
			return deleted.length;
		}
	});
	const columns: Columns = {
		removedAt: { lt: (value: string) => (row: Row) => (row.removedAt as string) < value },
		duration: { gt: (value: number) => (row: Row) => (row.duration as number) > value }
	};
	const names: Array<TableName> = ['GuildRemoval', 'ModerationAction', 'StickyRole', 'CommandLog', 'Guild'];
	const orm = { public: Object.fromEntries(names.map((name) => [name, query(name, () => true)])) };

	const db: object = {
		transaction: async <Result>(run: (tx: { orm: typeof orm }) => Promise<Result>) => {
			const snapshot = structuredClone(state);
			try {
				return await run({ orm });
			} catch (error) {
				Object.assign(state, snapshot);
				throw error;
			}
		}
	};
	return db as Database;
}

function createState(removedAt: number | null): State {
	const rows = [Guild, OtherGuild].map((guild) => ({ guildId: BigInt(guild) }));
	return {
		GuildRemoval: removedAt === null ? [] : [{ guildId: BigInt(Guild), removedAt: new Date(removedAt).toISOString() }],
		ModerationAction: rows.flatMap((row) => [
			{ ...row, id: 1, duration: 0 },
			{ ...row, id: 2, duration: 60_000 }
		]),
		StickyRole: rows,
		CommandLog: rows,
		Guild: rows.map((row) => ({ id: row.guildId }))
	};
}

describe('deleteGuildData', () => {
	const before = Now - 30 * Day;

	test('GIVEN a removal that is old enough THEN only the data of that guild goes, with the cases that may have a job', async () => {
		const state = createState(before - 1);
		const beforeCommit = vi.fn(async () => undefined);

		await expect(deleteGuildData(createDatabase(state), Guild, before, beforeCommit)).resolves.toBe(true);
		expect(beforeCommit).toHaveBeenCalledExactlyOnceWith({ temporaryCaseIds: [2] });
		expect(state.GuildRemoval).toEqual([]);
		expect(state.Guild).toEqual([{ id: BigInt(OtherGuild) }]);
		for (const name of ['ModerationAction', 'StickyRole', 'CommandLog'] as const) {
			expect(new Set(state[name].map((row) => row.guildId))).toEqual(new Set([BigInt(OtherGuild)]));
		}
	});

	test.each([
		['the bot was invited back, so no removal is recorded', null],
		['the removal started over', before + 1]
	])('GIVEN %s THEN nothing is deleted', async (_, removedAt) => {
		const state = createState(removedAt);
		const beforeCommit = vi.fn(async () => undefined);

		await expect(deleteGuildData(createDatabase(state), Guild, before, beforeCommit)).resolves.toBe(false);
		expect(beforeCommit).not.toHaveBeenCalled();
		expect(state).toEqual(createState(removedAt));
	});

	test('GIVEN what is kept out of the database cannot be cleaned up THEN nothing is deleted, the removal included', async () => {
		const state = createState(before - 1);
		const error = new Error('Connection is closed.');

		const beforeCommit = async () => {
			throw error;
		};

		await expect(deleteGuildData(createDatabase(state), Guild, before, beforeCommit)).rejects.toBe(error);
		expect(state).toEqual(createState(before - 1));
	});
});

describe('the tables of a guild', () => {
	/**
	 * The tables with an ID of a guild that do not go with the `Guild` row, and what happens to them. A new one has to be
	 * deleted by `deleteGuildData`, or be kept for a reason.
	 */
	const handled = {
		ModerationAction: 'deleted',
		StickyRole: 'deleted',
		CommandLog: 'deleted',
		GuildRemoval: 'deleted',
		AuditEvent: 'kept',
		JoinGuardSharedBan: 'kept',
		LegacyMigratedGuild: 'kept'
	};

	test('GIVEN the contract THEN every table goes with the guild by cascade, or is handled', () => {
		const tables = Object.entries(contract.storage.namespaces.public.entries.table);
		const cascading = new Set(['Guild']);
		const goes = (table: (typeof tables)[number][1]) =>
			table.foreignKeys.some((key) => 'onDelete' in key && key.onDelete === 'cascade' && cascading.has(key.target.tableName));
		for (let size = 0; size !== cascading.size;) {
			size = cascading.size;
			for (const [name, table] of tables) {
				if (goes(table)) {
					cascading.add(name);
				}
			}
		}

		const left = tables
			.filter(
				([name, table]) =>
					!cascading.has(name) && ('guild_id' in table.columns || 'tenant_id' in table.columns || table.foreignKeys.length > 0)
			)
			.map(([name]) => name);
		expect(left.sort()).toEqual(Object.keys(handled).sort());
	});
});
