#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/29f9d94db555b1a6361190cc5b00a554a7041f94c433c65b05bc3d533c589ec2/contract';
import endContract from '../../snapshots/29f9d94db555b1a6361190cc5b00a554a7041f94c433c65b05bc3d533c589ec2/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/1dc61f20b896e569f5e71e959608c6e004dacb7fd3643e5adbd8c889175d72d9/contract';
import startContract from '../../snapshots/1dc61f20b896e569f5e71e959608c6e004dacb7fd3643e5adbd8c889175d72d9/contract.json' with { type: 'json' };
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
