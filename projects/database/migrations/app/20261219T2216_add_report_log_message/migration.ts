#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/6544133df620cd0e7979d65b681635e91af386beef3fe83f9e6ce2aa25596127/contract';
import startContract from '../../snapshots/6544133df620cd0e7979d65b681635e91af386beef3fe83f9e6ce2aa25596127/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/8cdb4884779d455ec1a8e2a686d53c5f7f45b698e8607a16f3ae513bbd97e53b/contract';
import endContract from '../../snapshots/8cdb4884779d455ec1a8e2a686d53c5f7f45b698e8607a16f3ae513bbd97e53b/contract.json' with { type: 'json' };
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
