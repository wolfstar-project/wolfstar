#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/0467f6024b567030ef89e01118713bbc4fa417aa8d212c30f54ae0391676d4ec/contract';
import endContract from '../../snapshots/0467f6024b567030ef89e01118713bbc4fa417aa8d212c30f54ae0391676d4ec/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/8cdb4884779d455ec1a8e2a686d53c5f7f45b698e8607a16f3ae513bbd97e53b/contract';
import startContract from '../../snapshots/8cdb4884779d455ec1a8e2a686d53c5f7f45b698e8607a16f3ae513bbd97e53b/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'ReportNote',
				columns: [
					col('author_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('content', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
					col('created_at', 'timestamp(3)', {
						notNull: true,
						default: fn('now()'),
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('report_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } })
				],
				constraints: [primaryKey(['id'], { name: 'ReportNote_pkey' })]
			}),
			this.addColumn({
				schema: 'public',
				table: 'Report',
				column: col('claimed_at', 'timestamp(3)', {
					codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'Report',
				column: col('claimed_by', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
			}),
			this.addColumn({
				schema: 'public',
				table: 'Report',
				column: col('reopened_at', 'timestamp(3)', {
					codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'Report',
				column: col('reopened_by', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
			}),
			this.createIndex({
				schema: 'public',
				table: 'ReportNote',
				index: 'ReportNote_guild_id_report_id_idx',
				columns: ['guild_id', 'report_id']
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'ReportNote',
				foreignKey: {
					name: 'ReportNote_report_id_fkey',
					columns: ['report_id'],
					references: { schema: 'public', table: 'Report', columns: ['id'] },
					onDelete: 'cascade',
					onUpdate: 'cascade'
				}
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
