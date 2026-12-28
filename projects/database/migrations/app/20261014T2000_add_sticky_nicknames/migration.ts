#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/c24d640296311d8ba369e2e31441a7ea91185e4a820b89526a7b7f0880602df4/contract';
import endContract from '../../snapshots/c24d640296311d8ba369e2e31441a7ea91185e4a820b89526a7b7f0880602df4/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/a5069aea2ad18a7b455a0f3feb4140eb4a1e32a00fed397450312fd9cddcf3ed/contract';
import startContract from '../../snapshots/a5069aea2ad18a7b455a0f3feb4140eb4a1e32a00fed397450312fd9cddcf3ed/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'StickyNickname',
				columns: [
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('nickname', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
					col('user_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } })
				],
				constraints: [primaryKey(['guild_id', 'user_id'], { name: 'StickyNickname_pkey' })]
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'StickyNickname',
				foreignKey: {
					name: 'StickyNickname_guild_id_fkey',
					columns: ['guild_id'],
					references: { schema: 'public', table: 'Guild', columns: ['id'] },
					onDelete: 'cascade',
					onUpdate: 'cascade'
				}
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
