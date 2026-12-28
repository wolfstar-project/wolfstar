#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/b245b3db59b3496acc8d5c72f7da50e556ce7f3cdcde1059e650a7284e825f91/contract';
import endContract from '../../snapshots/b245b3db59b3496acc8d5c72f7da50e556ce7f3cdcde1059e650a7284e825f91/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b53d0adc3b93d7d7f8f69f057f769f05557200e264df0a69c90e84cfbd00e00e/contract';
import startContract from '../../snapshots/b53d0adc3b93d7d7f8f69f057f769f05557200e264df0a69c90e84cfbd00e00e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'GuildLogsOptions',
				column: col('components_layout', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
