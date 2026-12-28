#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/c2100d6279c509b6af459113ea585e9a56ad437638b7385ef9babc729cf55d4e/contract';
import startContract from '../../snapshots/c2100d6279c509b6af459113ea585e9a56ad437638b7385ef9babc729cf55d4e/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/19a7fd468ebd5a64d9a7598069404a12aeac0faa608b041e9639b3e05329c583/contract';
import endContract from '../../snapshots/19a7fd468ebd5a64d9a7598069404a12aeac0faa608b041e9639b3e05329c583/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'Report',
				column: col('log_channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
			}),
			this.addColumn({
				schema: 'public',
				table: 'Report',
				column: col('log_message_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
