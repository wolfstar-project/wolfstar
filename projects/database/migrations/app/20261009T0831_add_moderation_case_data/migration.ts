#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/1e7b69acdcda9b230681bd128ed42c6c2a6032b8fe87bde891ce2bfe37bae693/contract';
import endContract from '../../snapshots/1e7b69acdcda9b230681bd128ed42c6c2a6032b8fe87bde891ce2bfe37bae693/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/14f955e0eb211cb7dbb35df9fbbcb3cf6800acf980e49e0d96ad661ee08cb849/contract';
import startContract from '../../snapshots/14f955e0eb211cb7dbb35df9fbbcb3cf6800acf980e49e0d96ad661ee08cb849/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'ModerationCaseData',
				columns: [
					col('case_id', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
					col('channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('extra_data', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('message_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
				],
				constraints: [primaryKey(['case_id', 'guild_id'], { name: 'ModerationCaseData_pkey' })]
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'ModerationCaseData',
				foreignKey: {
					name: 'ModerationCaseData_guild_id_fkey',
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
