#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/8f884817eb327b426e3805527d902ebeac37f512cfe02709bef99461f1b69d4b/contract';
import startContract from '../../snapshots/8f884817eb327b426e3805527d902ebeac37f512cfe02709bef99461f1b69d4b/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/8a0612d4da3a88b519620ae3771128109ff2ea7714ec331c51a16e3ab7e089ea/contract';
import endContract from '../../snapshots/8a0612d4da3a88b519620ae3771128109ff2ea7714ec331c51a16e3ab7e089ea/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'MessageHistory',
				columns: [
					col('case_id', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
					col('created_at', 'timestamp(3)', {
						notNull: true,
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('expires_at', 'timestamp(3)', {
						notNull: true,
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('messages', '"jsonb"', {
						notNull: true,
						default: fn("'[]'::jsonb"),
						codecRef: {
							codecId: 'typed/json@1',
							typeParams: { tsType: 'PrismaJson.MessageHistoryMessages' }
						}
					}),
					col('moderator_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('user_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } })
				],
				constraints: [primaryKey(['id'], { name: 'MessageHistory_pkey' })]
			}),
			this.createIndex({
				schema: 'public',
				table: 'MessageHistory',
				index: 'MessageHistory_guild_id_idx',
				columns: ['guild_id']
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'MessageHistory',
				foreignKey: {
					name: 'MessageHistory_guild_id_fkey',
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
