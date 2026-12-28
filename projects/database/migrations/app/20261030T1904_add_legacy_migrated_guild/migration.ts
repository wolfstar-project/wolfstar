#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/afbc2167ea90826bb0597ae7056ed04712fde2a77dd1a4ae23c48d122d92e365/contract';
import startContract from '../../snapshots/afbc2167ea90826bb0597ae7056ed04712fde2a77dd1a4ae23c48d122d92e365/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/53e3c3fe814ed088232bf4e67fb459fd90289d61b699c570763e6c8e1530e55e/contract';
import endContract from '../../snapshots/53e3c3fe814ed088232bf4e67fb459fd90289d61b699c570763e6c8e1530e55e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'LegacyMigratedGuild',
				columns: [
					col('followed_up_at', 'timestamp(3)', {
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('migrated_at', 'timestamp(3)', {
						notNull: true,
						default: fn('now()'),
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					})
				],
				constraints: [primaryKey(['guild_id'], { name: 'LegacyMigratedGuild_pkey' })]
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
