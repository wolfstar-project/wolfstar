#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/ce856dc96bd2f1910a6999c77d58d46a32aad91e0f6213bd28b5de4fe38504c2/contract';
import endContract from '../../snapshots/ce856dc96bd2f1910a6999c77d58d46a32aad91e0f6213bd28b5de4fe38504c2/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/1691678409b72de1ba5083255c83fcaff1446bcf50266bf378b62e0ce8f3c9ab/contract';
import startContract from '../../snapshots/1691678409b72de1ba5083255c83fcaff1446bcf50266bf378b62e0ce8f3c9ab/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'GuildWarnThreshold',
				columns: [
					col('action', '"GuildAutoModerationHardAction"', {
						notNull: true,
						codecRef: {
							codecId: 'pg/enum@1',
							typeParams: { typeName: 'GuildAutoModerationHardAction' }
						}
					}),
					col('count', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
					col('duration', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('period', 'int4', {
						notNull: true,
						default: lit(0),
						codecRef: { codecId: 'pg/int4@1' }
					})
				],
				constraints: [primaryKey(['id'], { name: 'GuildWarnThreshold_pkey' })]
			}),
			this.addUnique({
				schema: 'public',
				table: 'GuildWarnThreshold',
				constraint: 'GuildWarnThreshold_guild_id_count_key',
				columns: ['guild_id', 'count']
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'GuildWarnThreshold',
				foreignKey: {
					name: 'GuildWarnThreshold_guild_id_fkey',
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
