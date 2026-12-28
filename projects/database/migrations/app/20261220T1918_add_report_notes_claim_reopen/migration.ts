#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/04ca2afe6d87f3c9a1adfb92e17fa87aa234b5b509cdb0d97bfca62068c670fb/contract';
import endContract from '../../snapshots/04ca2afe6d87f3c9a1adfb92e17fa87aa234b5b509cdb0d97bfca62068c670fb/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/19a7fd468ebd5a64d9a7598069404a12aeac0faa608b041e9639b3e05329c583/contract';
import startContract from '../../snapshots/19a7fd468ebd5a64d9a7598069404a12aeac0faa608b041e9639b3e05329c583/contract.json' with { type: 'json' };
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
