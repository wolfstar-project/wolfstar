#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/6439b82c80862c000a68f9c9a128c64952a1ec003725c895fde2b2dba075f331/contract';
import endContract from '../../snapshots/6439b82c80862c000a68f9c9a128c64952a1ec003725c895fde2b2dba075f331/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/1e7b69acdcda9b230681bd128ed42c6c2a6032b8fe87bde891ce2bfe37bae693/contract';
import startContract from '../../snapshots/1e7b69acdcda9b230681bd128ed42c6c2a6032b8fe87bde891ce2bfe37bae693/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'MessageUpdateStyle',
				members: ['Difference', 'Separate']
			}),
			this.createTable({
				schema: 'public',
				table: 'GuildLogsOptions',
				columns: [
					col('id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('message_update_style', '"MessageUpdateStyle"', {
						notNull: true,
						default: lit('Difference'),
						codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'MessageUpdateStyle' } }
					})
				],
				constraints: [primaryKey(['id'], { name: 'GuildLogsOptions_pkey' })]
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'GuildLogsOptions',
				foreignKey: {
					name: 'GuildLogsOptions_id_fkey',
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
