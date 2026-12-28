#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/6439b82c80862c000a68f9c9a128c64952a1ec003725c895fde2b2dba075f331/contract';
import startContract from '../../snapshots/6439b82c80862c000a68f9c9a128c64952a1ec003725c895fde2b2dba075f331/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/82c9aaf02ee3ed1704fb6208e4e13f325abc84420fbbbfdfe31fdc7553502a88/contract';
import endContract from '../../snapshots/82c9aaf02ee3ed1704fb6208e4e13f325abc84420fbbbfdfe31fdc7553502a88/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'HoneypotAction',
				members: ['Kick', 'Softban', 'Ban']
			}),
			this.createTable({
				schema: 'public',
				table: 'GuildHoneypot',
				columns: [
					col('action', '"HoneypotAction"', {
						notNull: true,
						default: lit('Softban'),
						codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'HoneypotAction' } }
					}),
					col('channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('direct_message', 'bool', {
						notNull: true,
						default: lit(true),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('keep_active', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('log_channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('random_name', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('warning', 'bool', {
						notNull: true,
						default: lit(true),
						codecRef: { codecId: 'pg/bool@1' }
					})
				],
				constraints: [primaryKey(['id'], { name: 'GuildHoneypot_pkey' })]
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'GuildHoneypot',
				foreignKey: {
					name: 'GuildHoneypot_id_fkey',
					columns: ['id'],
					references: { schema: 'public', table: 'Modules', columns: ['id'] },
					onDelete: 'cascade',
					onUpdate: 'cascade'
				}
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
