#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/e8c4ec4076d979337a61f94af80edd49a22212840ce2c908cb92fb491ceb84c3/contract';
import endContract from '../../snapshots/e8c4ec4076d979337a61f94af80edd49a22212840ce2c908cb92fb491ceb84c3/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/9bcca33f1c37d11b241106cacd3819f392037b6f0ed3f4c6e48869c323a685d9/contract';
import startContract from '../../snapshots/9bcca33f1c37d11b241106cacd3819f392037b6f0ed3f4c6e48869c323a685d9/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'GuildHoneypot',
				column: col('channels', 'int8[]', {
					notNull: true,
					default: lit([]),
					codecRef: { codecId: 'pg/int8@1', many: true }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildHoneypot',
				column: col('chaos_name', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildHoneypot',
				column: col('ensure_deletion', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildHoneypot',
				column: col('forward_message', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildHoneypot',
				column: col('recent_delete', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildHoneypot',
				column: col('recreate', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildHoneypot',
				column: col('reinvite', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildHoneypot',
				column: col('timeout_first', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			}),
			this.addCheckConstraint({
				schema: 'public',
				table: 'GuildHoneypot',
				constraint: 'GuildHoneypot_channels_elem_not_null_6ac6295a',
				expression: 'array_position("channels", NULL) IS NULL'
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
