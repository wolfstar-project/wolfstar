import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import { Client } from 'pg';
import type { Contract } from '../src/generated/prisma/contract.d.ts';
import contractJson from '../src/generated/prisma/contract.json' with { type: 'json' };
import type { AppealQuestion } from '../src/settings/appeals/types.ts';
import { typedJsonRuntime } from '../src/typed-json/runtime.ts';

/**
 * A Postgres server the tests make a database on, and drop it. CI has one, and without it they are skipped:
 * `MIGRATION_TEST_DATABASE_URL=postgres://… pnpm exec vitest run projects/database/tests/upgrade.test.ts`
 */
const serverUrl = process.env.MIGRATION_TEST_DATABASE_URL;

const GuildId = 254_360_814_063_058_944n;

describe.skipIf(!serverUrl)('deploy of a database Prisma 8.0.0-rc.13 signed', () => {
	const name = `wolfstar_upgrade_${randomUUID().replaceAll('-', '')}`;
	const url = new URL(serverUrl ?? 'postgres://localhost');
	url.pathname = `/${name}`;

	async function query<Row extends object>(connectionString: string, sql: string) {
		const client = new Client({ connectionString });
		await client.connect();
		try {
			const { rows } = await client.query<Row>(sql);
			return rows;
		} finally {
			await client.end();
		}
	}

	/** Runs the step as the image does, with nothing of the environment of the tests. */
	function deploy() {
		const { status, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/deploy.ts', import.meta.url))], {
			cwd: fileURLToPath(new URL('../', import.meta.url)),
			encoding: 'utf8',
			env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', DATABASE_URL: url.href }
		});
		return { status, stderr };
	}

	const readSignatures = () => query<{ hash: string }>(url.href, `SELECT core_hash AS "hash" FROM prisma.signatures WHERE space = 'app'`);

	beforeAll(async () => {
		await query(serverUrl!, `CREATE DATABASE ${name}`);
		// The dump is a database that version signed, some migrations behind:
		await query(url.href, await readFile(new URL('../legacy/schema.sql', import.meta.url), 'utf8'));
		await query(url.href, `INSERT INTO public."Guild" (id) VALUES (${GuildId})`);
	}, 30_000);

	afterAll(() => query(serverUrl!, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));

	test('GIVEN pending migrations THEN they run, the rows stay, and it is signed with the current contract', async () => {
		expect(deploy()).toMatchObject({ status: 0 });

		expect(await readSignatures()).toEqual([{ hash: contractJson.storage.storageHash }]);
		// The table of a migration the dump does not have:
		expect(await query(url.href, `SELECT to_regclass('public."GuildRemoval"')::text AS "table"`)).toEqual([{ table: '"GuildRemoval"' }]);
		expect(await query(url.href, 'SELECT id::text FROM public."Guild"')).toEqual([{ id: String(GuildId) }]);
	}, 90_000);

	test('GIVEN the upgraded database THEN the next start changes nothing', async () => {
		expect(deploy()).toMatchObject({ status: 0 });
		expect(await readSignatures()).toEqual([{ hash: contractJson.storage.storageHash }]);
	}, 60_000);

	test('GIVEN the upgraded database THEN the client writes and reads a typed JSON column', async () => {
		const db = postgres({ url: url.href, contract: contractFromJson<Contract>(contractJson), extensions: [typedJsonRuntime] });
		const forms = db.orm.public.AppealForm;
		const questions: Array<AppealQuestion> = [
			{ id: 'q', kind: 'text', label: String.raw`è "x" \ 😀`, long: true, maxLength: 100, required: true }
		];
		try {
			await forms.create({ guildId: GuildId, name: 'form', position: 0, questions });
			expect((await forms.first({ guildId: GuildId }))?.questions).toEqual(questions);

			await forms.where({ guildId: GuildId }).updateAll({ questions: [] });
			expect((await forms.first({ guildId: GuildId }))?.questions).toEqual([]);
			// A write that would reach every row is refused before it is sent:
			await expect(async () => await forms.where({}).deleteAll()).rejects.toMatchObject({ code: 'ORM.WHERE_MISSING' });
		} finally {
			await db.close();
		}
	}, 30_000);
});
