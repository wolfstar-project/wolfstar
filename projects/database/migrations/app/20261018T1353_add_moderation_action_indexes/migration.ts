#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/d35af483b7c9777c4a5d2bed29c6c122ca4dabb24013d5022543b9dbd82c2544/contract';
import endContract from '../../snapshots/d35af483b7c9777c4a5d2bed29c6c122ca4dabb24013d5022543b9dbd82c2544/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/9a083f4050af5eea2a57ebcc758330c0e1a08eebf388cf3c99a3423127791502/contract';
import startContract from '../../snapshots/9a083f4050af5eea2a57ebcc758330c0e1a08eebf388cf3c99a3423127791502/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, rawSql } from '@prisma/orm-postgres/migration';

/**
 * Creates an index of `ModerationAction` when it is not there. The table is owned outside this repository, so the planner
 * has nothing to do for it, and the migrations of the website may create the index first.
 */
function createIndex(name: string, columns: readonly string[], label: string) {
	const regclass = `"public"."${name}"`;
	return rawSql({
		id: `index.ModerationAction.${name}`,
		label,
		summary: `Creates index "${name}" on "ModerationAction" when it does not have it`,
		operationClass: 'additive',
		target: { id: 'postgres', details: { schema: 'public', objectType: 'index', name, table: 'ModerationAction' } },
		precheck: [],
		execute: [
			{
				description: `create index "${name}"`,
				sql: `CREATE INDEX IF NOT EXISTS "${name}" ON "public"."ModerationAction" (${columns.map((column) => `"${column}"`).join(', ')})`,
				params: []
			}
		],
		postcheck: [
			{
				description: `verify index "${name}" exists`,
				sql: 'SELECT (to_regclass($1)) IS NOT NULL AS "result"',
				params: [regclass]
			}
		]
	});
}

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			// The cases of a guild, newest first, which the bot reads whole and the moderation log of the dashboard will read
			// once it moves from the old `moderation` table to this one (wolfstar.rocks `feat/moderation-cases`): read
			// backwards, the index gives `created_at DESC, id DESC` with no sort.
			createIndex('ModerationAction_guild_id_created_at_id_idx', ['guild_id', 'created_at', 'id'], 'Index the cases of a guild by their date'),
			// The cases of a member, which the bot reads on every moderation command, warning, appeal and voice connection.
			createIndex(
				'ModerationAction_guild_id_target_id_created_at_idx',
				['guild_id', 'target_id', 'created_at'],
				'Index the cases of a member by their date'
			)
		];
	}
}

MigrationCLI.run(import.meta.url, M);
