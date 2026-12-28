#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/02c6e12061230e66e565680512684ee3ac6e89640c835c7b21e415d822cce720/contract';
import startContract from '../../snapshots/02c6e12061230e66e565680512684ee3ac6e89640c835c7b21e415d822cce720/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/37e6e4f7427fe178db58df165e3f781736b68e451835c065f28897c8500ecaab/contract';
import endContract from '../../snapshots/37e6e4f7427fe178db58df165e3f781736b68e451835c065f28897c8500ecaab/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createTable({
				schema: 'public',
				table: 'GuildAutoModerationZalgo',
				columns: [
					col('enabled', 'bool', { codecRef: { codecId: 'pg/bool@1' } }),
					col('hard_action', '"GuildAutoModerationHardAction"', {
						notNull: true,
						codecRef: {
							codecId: 'pg/enum@1',
							typeParams: { typeName: 'GuildAutoModerationHardAction' }
						}
					}),
					col('hard_action_duration', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
					col('id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('ignored_channels', 'int8[]', {
						notNull: true,
						default: lit([]),
						codecRef: { codecId: 'pg/int8@1', many: true }
					}),
					col('ignored_roles', 'int8[]', {
						notNull: true,
						default: lit([]),
						codecRef: { codecId: 'pg/int8@1', many: true }
					}),
					col('maximum', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
					col('soft_action', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
					col('threshold_duration', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
					col('threshold_maximum', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } })
				],
				constraints: [primaryKey(['id'], { name: 'GuildAutoModerationZalgo_pkey' })]
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'GuildAutoModerationZalgo',
				foreignKey: {
					name: 'GuildAutoModerationZalgo_id_fkey',
					columns: ['id'],
					references: { schema: 'public', table: 'GuildAutoModeration', columns: ['id'] },
					onDelete: 'cascade',
					onUpdate: 'cascade'
				}
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
