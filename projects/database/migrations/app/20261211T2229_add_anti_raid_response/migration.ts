#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/32851e096d63daea97acb8811302ea769aebcecd26b2aa1ad87886ca86e56a57/contract';
import startContract from '../../snapshots/32851e096d63daea97acb8811302ea769aebcecd26b2aa1ad87886ca86e56a57/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/6544133df620cd0e7979d65b681635e91af386beef3fe83f9e6ce2aa25596127/contract';
import endContract from '../../snapshots/6544133df620cd0e7979d65b681635e91af386beef3fe83f9e6ce2aa25596127/contract.json' with { type: 'json' };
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
