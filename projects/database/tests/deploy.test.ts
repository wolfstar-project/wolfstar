import { readFile } from 'node:fs/promises';
import { readMigrationGraph } from '../scripts/check-migrations.ts';
import { resolveSchemaStep, resolveMigrationUrl, resolveSignature, shouldDeploy } from '../scripts/deploy.ts';

describe('deploy step', () => {
	describe('resolveMigrationUrl', () => {
		test('GIVEN only the URL of the bot THEN it is used', () => {
			expect(resolveMigrationUrl({ DATABASE_URL: 'postgres://pooled' })).toBe('postgres://pooled');
		});

		test('GIVEN a URL for the migrations THEN it wins, since a pooler does not keep what a migration needs', () => {
			expect(resolveMigrationUrl({ DATABASE_URL: 'postgres://pooled', DATABASE_MIGRATION_URL: 'postgres://direct' })).toBe('postgres://direct');
		});

		test('GIVEN no URL THEN it throws and does not name a value', () => {
			expect(() => resolveMigrationUrl({ DATABASE_MIGRATION_URL: '' })).toThrow('DATABASE_URL');
		});
	});

	describe('resolveSchemaStep', () => {
		test('GIVEN no tables THEN the schema is applied', () => {
			expect(resolveSchemaStep({ hasGuild: false, hasSignature: false })).toBe('apply');
		});

		test('GIVEN a signed database THEN only the migrations run', () => {
			expect(resolveSchemaStep({ hasGuild: true, hasSignature: true })).toBe('migrate');
		});

		test('GIVEN tables nothing signed THEN it stops and tells why', () => {
			expect(() => resolveSchemaStep({ hasGuild: true, hasSignature: false })).toThrow('prisma db sign');
		});
	});

	describe('resolveSignature', () => {
		test('GIVEN a database an older Prisma signed THEN it is signed with the new hash of the same contract', () => {
			expect(resolveSignature('old', { old: 'new', latest: 'head' })).toBe('new');
		});

		test('GIVEN a database this Prisma signed, or none did THEN nothing is signed', () => {
			expect(resolveSignature('new', { old: 'new' })).toBeNull();
			expect(resolveSignature(null, { old: 'new' })).toBeNull();
		});

		test('GIVEN the hashes of the repository THEN each leads to a contract the migrations start from', async () => {
			const renamed = JSON.parse(await readFile(new URL('../legacy/contract-hashes.json', import.meta.url), 'utf8')) as Record<string, string>;
			const { edges } = await readMigrationGraph(new URL('../migrations/app/', import.meta.url));
			const starts = new Set(edges.map(({ from }) => from));
			expect(Object.values(renamed).filter((hash) => !starts.has(hash))).toEqual([]);
		});
	});

	describe('start script', () => {
		// The shell emulator of pnpm (`shellEmulator` in `pnpm-workspace.yaml`) has no `exec`: the bot would never start.
		test('GIVEN the start script of the bot THEN it runs under the shell of pnpm', async () => {
			const manifest = JSON.parse(await readFile(new URL('../../bot/package.json', import.meta.url), 'utf8')) as { scripts: { start: string } };
			expect(manifest.scripts.start).toContain('migrate:deploy');
			expect(manifest.scripts.start).not.toMatch(/\bexec\b/);
		});
	});

	describe('shouldDeploy', () => {
		test('GIVEN a worker THEN it leaves the schema to the gateway', () => {
			expect(shouldDeploy({ NODE_ENV: 'production', BOT_MODE: 'worker' })).toBe(false);
		});

		test('GIVEN the gateway of an image THEN it applies the schema', () => {
			expect(shouldDeploy({ NODE_ENV: 'production' })).toBe(true);
			expect(shouldDeploy({ NODE_ENV: 'production', BOT_MODE: 'gateway' })).toBe(true);
		});

		test('GIVEN a process out of an image THEN `pnpm start` leaves the schema alone', () => {
			expect(shouldDeploy({})).toBe(false);
			expect(shouldDeploy({ NODE_ENV: 'development' })).toBe(false);
		});
	});
});
