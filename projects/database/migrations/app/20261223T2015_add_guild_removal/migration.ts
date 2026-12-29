#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/04ca2afe6d87f3c9a1adfb92e17fa87aa234b5b509cdb0d97bfca62068c670fb/contract';
import startContract from '../../snapshots/04ca2afe6d87f3c9a1adfb92e17fa87aa234b5b509cdb0d97bfca62068c670fb/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/ecff3b5eea11ee1e1314399961872538cbe2b45c72eb6ab7bd8ce21fa2c125f5/contract';
import endContract from '../../snapshots/ecff3b5eea11ee1e1314399961872538cbe2b45c72eb6ab7bd8ce21fa2c125f5/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'GuildRemoval',
				columns: [
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('removed_at', 'timestamp(3)', {
						notNull: true,
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					})
				],
				constraints: [primaryKey(['guild_id'], { name: 'GuildRemoval_pkey' })]
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
