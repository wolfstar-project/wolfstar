#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/475de85377a531a58ba323c94aafbba1a6a7a1bf2896fd3a2e8e2ce7b8dbae5f/contract';
import startContract from '../../snapshots/475de85377a531a58ba323c94aafbba1a6a7a1bf2896fd3a2e8e2ce7b8dbae5f/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/a8e9d7d22db62e996471b0cfa19d291da32495b3424f6ae906fe7ec1455c066e/contract';
import endContract from '../../snapshots/a8e9d7d22db62e996471b0cfa19d291da32495b3424f6ae906fe7ec1455c066e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'AntiNukeIncident',
				column: col('action_count', 'int4', {
					notNull: true,
					default: lit(0),
					codecRef: { codecId: 'pg/int4@1' }
				})
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
