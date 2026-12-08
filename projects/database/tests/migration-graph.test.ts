import { access } from 'node:fs/promises';
import { analyzeMigrationGraph, readMigrationGraph, type MigrationEdge } from '../scripts/check-migrations.ts';

const directory = new URL('../migrations/app/', import.meta.url);

const chain: MigrationEdge[] = [
	{ name: '20260101T0000_baseline', from: null, to: 'a' },
	{ name: '20260102T0000_second', from: 'a', to: 'b' },
	{ name: '20260103T0000_third', from: 'b', to: 'c' }
];

describe('analyzeMigrationGraph', () => {
	test('GIVEN one chain that ends at the ref THEN it is accepted', () => {
		expect(analyzeMigrationGraph(chain, 'c')).toEqual({ _tag: 'Ok', head: 'c' });
	});

	test('GIVEN two migrations that start from the same state THEN the fork is named', () => {
		const forked = [...chain.slice(0, 2), { name: '20260103T0000_other', from: 'a', to: 'x' }];
		const result = analyzeMigrationGraph(forked, 'x');

		expect(result._tag).toBe('Err');
		expect(result._tag === 'Err' && result.problems).toContainEqual({
			_tag: 'Fork',
			from: 'a',
			migrations: ['20260102T0000_second', '20260103T0000_other']
		});
	});

	test('GIVEN a ref that is not the end of the chain THEN it is refused', () => {
		expect(analyzeMigrationGraph(chain, 'b')).toEqual({ _tag: 'Err', problems: [{ _tag: 'RefNotHead', ref: 'b', head: 'c' }] });
	});

	test('GIVEN a migration that starts from a state no migration reaches THEN it is refused', () => {
		const result = analyzeMigrationGraph([...chain, { name: '20260104T0000_lost', from: 'z', to: 'd' }], 'c');

		expect(result).toEqual({ _tag: 'Err', problems: [{ _tag: 'Unreachable', migration: '20260104T0000_lost' }] });
	});

	test('GIVEN no baseline THEN it is refused', () => {
		const result = analyzeMigrationGraph(chain.slice(1), 'c');

		expect(result._tag === 'Err' && result.problems).toContainEqual({ _tag: 'NoBaseline' });
	});
});

describe('committed migrations', () => {
	test('the deploy ref points to committed contract artifacts', async () => {
		const { ref } = await readMigrationGraph(directory);

		for (const file of ['contract.json', 'contract.d.ts']) {
			await expect(access(new URL(`../snapshots/${ref}/${file}`, directory))).resolves.toBeUndefined();
		}
	});
});
