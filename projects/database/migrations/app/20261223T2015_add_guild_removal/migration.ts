#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/0467f6024b567030ef89e01118713bbc4fa417aa8d212c30f54ae0391676d4ec/contract';
import startContract from '../../snapshots/0467f6024b567030ef89e01118713bbc4fa417aa8d212c30f54ae0391676d4ec/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/634a2026f0321bdc717d3e0e3bbd5f96c9e787c08c27786a08039680681e9470/contract';
import endContract from '../../snapshots/634a2026f0321bdc717d3e0e3bbd5f96c9e787c08c27786a08039680681e9470/contract.json' with { type: 'json' };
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
