#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/6ba37441dc8da85d009e2e597d9220ea692bb9b0664d8c12ecf35412c00da40c/contract';
import startContract from '../../snapshots/6ba37441dc8da85d009e2e597d9220ea692bb9b0664d8c12ecf35412c00da40c/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/abacd2cba60ddf12d874ed6d8fdf46bbdb39fd56dcbac107f126d082334cecfc/contract';
import endContract from '../../snapshots/abacd2cba60ddf12d874ed6d8fdf46bbdb39fd56dcbac107f126d082334cecfc/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'Appeal',
				column: col('channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
			}),
			this.addColumn({
				schema: 'public',
				table: 'Appeal',
				column: col('message_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
