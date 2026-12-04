#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/279db39578345976b2713a969c594bfa17b6f008d8092b1627eb6196d7fed4b0/contract';
import endContract from '../../snapshots/279db39578345976b2713a969c594bfa17b6f008d8092b1627eb6196d7fed4b0/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/29f9d94db555b1a6361190cc5b00a554a7041f94c433c65b05bc3d533c589ec2/contract';
import startContract from '../../snapshots/29f9d94db555b1a6361190cc5b00a554a7041f94c433c65b05bc3d533c589ec2/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'GuildAppeals',
				column: col('warnings', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
