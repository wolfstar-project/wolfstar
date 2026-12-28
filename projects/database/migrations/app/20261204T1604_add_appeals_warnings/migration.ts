#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/3ec1bc1afcf62310dfd1380356802879b019d88776de371a2e52392adf94180f/contract';
import endContract from '../../snapshots/3ec1bc1afcf62310dfd1380356802879b019d88776de371a2e52392adf94180f/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b245b3db59b3496acc8d5c72f7da50e556ce7f3cdcde1059e650a7284e825f91/contract';
import startContract from '../../snapshots/b245b3db59b3496acc8d5c72f7da50e556ce7f3cdcde1059e650a7284e825f91/contract.json' with { type: 'json' };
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
