#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/f670d7743ee4d64ca9a401eea3f44ae4ed31d01a27a31498cd5be822ac5d4e17/contract';
import startContract from '../../snapshots/f670d7743ee4d64ca9a401eea3f44ae4ed31d01a27a31498cd5be822ac5d4e17/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/aa2e5341fdf3086de6b20de03f5b0198cd079238e40aa862a4be02ebdfbb62d7/contract';
import endContract from '../../snapshots/aa2e5341fdf3086de6b20de03f5b0198cd079238e40aa862a4be02ebdfbb62d7/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'GuildModerationReason',
				columns: [
					col('alias', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('reason', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } })
				],
				constraints: [primaryKey(['id'], { name: 'GuildModerationReason_pkey' })]
			}),
			this.addUnique({
				schema: 'public',
				table: 'GuildModerationReason',
				constraint: 'GuildModerationReason_guild_id_alias_key',
				columns: ['guild_id', 'alias']
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'GuildModerationReason',
				foreignKey: {
					name: 'GuildModerationReason_guild_id_fkey',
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
