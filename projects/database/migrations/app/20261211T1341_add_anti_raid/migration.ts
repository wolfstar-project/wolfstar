#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/32851e096d63daea97acb8811302ea769aebcecd26b2aa1ad87886ca86e56a57/contract';
import endContract from '../../snapshots/32851e096d63daea97acb8811302ea769aebcecd26b2aa1ad87886ca86e56a57/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/eca0e019fc9a1f95e7e0efde32083d9c24eb427a7b84203f938e322df72834f5/contract';
import startContract from '../../snapshots/eca0e019fc9a1f95e7e0efde32083d9c24eb427a7b84203f938e322df72834f5/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'GuildAntiRaid',
				columns: [
					col('alert_role_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('duration', 'int4', {
						notNull: true,
						default: lit(900),
						codecRef: { codecId: 'pg/int4@1' }
					}),
					col('enabled', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('kick_members', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('log_channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('threshold', 'int4', {
						notNull: true,
						default: lit(10),
						codecRef: { codecId: 'pg/int4@1' }
					}),
					col('window', 'int4', {
						notNull: true,
						default: lit(30),
						codecRef: { codecId: 'pg/int4@1' }
					})
				],
				constraints: [primaryKey(['id'], { name: 'GuildAntiRaid_pkey' })]
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'GuildAntiRaid',
				foreignKey: {
					name: 'GuildAntiRaid_id_fkey',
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
