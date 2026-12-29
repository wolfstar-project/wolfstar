import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';

type Environment = Record<string, string | undefined>;

/**
 * Whether a process brings the schema up to date before it starts: the ones of an image, which sets `NODE_ENV`, so a
 * local `pnpm start` leaves a database that was not made by these migrations alone, but a worker of the broker, whose
 * gateway does it.
 */
export function shouldDeploy(env: Environment): boolean {
	return env.NODE_ENV === 'production' && env.BOT_MODE !== 'worker';
}

/**
 * The connection a migration runs on: `DATABASE_MIGRATION_URL` when it is set, since a transaction pooler does not keep
 * what a migration holds between statements, else the one of the bot.
 */
export function resolveMigrationUrl(env: Environment): string {
	const url = env.DATABASE_MIGRATION_URL || env.DATABASE_URL;
	if (!url) throw new Error('DATABASE_URL is not set.');
	return url;
}

/**
 * What a database needs before its migrations: the schema when it has no tables. Tables nothing signed were not made by
 * this step (the migration of the website, when it went first) and the migrations cannot start from them.
 */
export function resolveSchemaStep({ hasGuild, hasSignature }: { hasGuild: boolean; hasSignature: boolean }): 'apply' | 'migrate' {
	if (!hasGuild) return 'apply';
	if (hasSignature) return 'migrate';
	throw new Error('The database has a "Guild" table and no Prisma signature: check it against the contract, then run `prisma db sign`.');
}

/**
 * The contract to sign a database with before its migrations, or `null` when it needs none.
 *
 * @remarks Prisma 8.0 computes the hash of a contract in another way than 8.0.0-rc.13 did, so the hash in a
 * database that version signed is of no migration anymore. The database is signed with the new hash of the same
 * contract, never with the latest one: the migrations it still lacks would count as applied.
 *
 * @param signed - The hash the database is signed with.
 * @param renamed - The new hash of each contract, by the one it had (`legacy/contract-hashes.json`).
 */
export function resolveSignature(signed: string | null, renamed: Readonly<Record<string, string>>): string | null {
	return signed === null ? null : (renamed[signed] ?? null);
}

/**
 * Reads the hash of the contract the database is signed with. Prisma 8.0 moved it from `prisma_contract.marker`
 * to `prisma.signatures`, which its first command on a database does, before the command itself may fail.
 */
async function readSignature(client: Client): Promise<string | null> {
	const { rows: tables } = await client.query<{ name: string | null }>(
		`SELECT coalesce(to_regclass('prisma.signatures'), to_regclass('prisma_contract.marker'))::text AS "name"`
	);
	// The name comes from the catalogue, quoted as it has to be:
	const { name } = tables[0];
	if (name === null) return null;

	const { rows } = await client.query<{ hash: string }>(`SELECT core_hash AS "hash" FROM ${name} WHERE space = 'app'`);
	return rows[0]?.hash ?? null;
}

/**
 * Applies `legacy/schema.sql` when the database has no `Guild` table. The tables of the new schema have other names than
 * the legacy ones, so they live side by side.
 *
 * @returns The hash of the contract the database is signed with.
 */
async function applySchema(client: Client): Promise<string | null> {
	const { rows } = await client.query<{ guild: string | null }>(`SELECT to_regclass('public."Guild"')::text AS "guild"`);
	const signature = await readSignature(client);
	if (resolveSchemaStep({ hasGuild: rows[0].guild !== null, hasSignature: signature !== null }) === 'migrate') return signature;

	console.log('[deploy] The database has no schema, applying it.');
	const schema = await readFile(new URL('../legacy/schema.sql', import.meta.url), 'utf8');
	await client.query('BEGIN');
	try {
		await client.query(schema);
		await client.query('COMMIT');
	} catch (error) {
		await client.query('ROLLBACK').catch(() => null);
		throw error;
	}

	return readSignature(client);
}

/**
 * Runs a command of Prisma on the connection the environment gives `prisma.config.ts`.
 */
function runPrisma(url: string, args: ReadonlyArray<string>) {
	const { status } = spawnSync('pnpm', ['exec', 'prisma', ...args], { env: { ...process.env, DATABASE_URL: url }, stdio: 'inherit' });
	if (status !== 0) throw new Error(`prisma ${args.join(' ')} exited with ${status}.`);
}

async function main() {
	await import('varlock/auto-load');
	if (!shouldDeploy(process.env)) return;

	const url = resolveMigrationUrl(process.env);
	const renamed = JSON.parse(await readFile(new URL('../legacy/contract-hashes.json', import.meta.url), 'utf8')) as Record<string, string>;
	const client = new Client({ connectionString: url });
	await client.connect();

	try {
		// Held until the connection ends, so a process that starts at the same time reads the signature after the migrations
		// of this one: with the one it had before, it would sign the database with a contract it is past.
		await client.query(`SELECT pg_advisory_lock(hashtextextended('deploy:schema', 0))`);
		const signature = resolveSignature(await applySchema(client), renamed);
		// The refs are files of the repository, which a deploy leaves as they are:
		if (signature !== null) runPrisma(url, ['db', 'sign', '--no-advance-ref', signature]);
		runPrisma(url, ['db', 'migrate', '--no-advance-ref']);
	} finally {
		await client.end();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
