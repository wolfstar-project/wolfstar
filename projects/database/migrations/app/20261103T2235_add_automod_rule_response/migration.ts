#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/6cf4bf09ea39ff799860c9ec08c698ac96f181bde7d9bb4bbeed70f0205642bf/contract';
import startContract from '../../snapshots/6cf4bf09ea39ff799860c9ec08c698ac96f181bde7d9bb4bbeed70f0205642bf/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/485696f9824f1cb2bfab6a6c3ea22675105015a7844e1606d9fb005d8e628424/contract';
import endContract from '../../snapshots/485696f9824f1cb2bfab6a6c3ea22675105015a7844e1606d9fb005d8e628424/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'GuildAutoModerationRule',
				column: col('log_channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildAutoModerationRule',
				column: col('response', 'text', { codecRef: { codecId: 'pg/text@1' } })
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
