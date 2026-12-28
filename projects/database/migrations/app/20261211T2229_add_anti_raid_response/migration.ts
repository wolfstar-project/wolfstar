#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/814e2b669aec081cc8d16a3766aad5e6bd812c3f812b92c50bde26f80bf1fbef/contract';
import startContract from '../../snapshots/814e2b669aec081cc8d16a3766aad5e6bd812c3f812b92c50bde26f80bf1fbef/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/c2100d6279c509b6af459113ea585e9a56ad437638b7385ef9babc729cf55d4e/contract';
import endContract from '../../snapshots/c2100d6279c509b6af459113ea585e9a56ad437638b7385ef9babc729cf55d4e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'GuildAntiRaid',
				column: col('lockdown', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildAntiRaid',
				column: col('native_block', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildAntiRaid',
				column: col('raise_verification', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildAntiRaid',
				column: col('slowmode', 'int4', {
					notNull: true,
					default: lit(0),
					codecRef: { codecId: 'pg/int4@1' }
				})
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
