#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/285803e649ca0ec28348b264cd14f13bcb77504d9ea80217abc31ba6bb22fd5d/contract';
import startContract from '../../snapshots/285803e649ca0ec28348b264cd14f13bcb77504d9ea80217abc31ba6bb22fd5d/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/4623698ca9afdcf39d517b4f994583eb53c23a9a6738bc054d438adb7f190960/contract';
import endContract from '../../snapshots/4623698ca9afdcf39d517b4f994583eb53c23a9a6738bc054d438adb7f190960/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, rawSql } from '@prisma/orm-postgres/migration';

const target = { id: 'postgres', details: { schema: 'public', objectType: 'table', name: 'ModerationAction' } } as const;

/**
 * An ID of a case: a letter from `a` to `f`, then seven characters of hexadecimal.
 */
const hashExpression = `(chr(97 + floor(random() * 6)::int) || substr(md5(random()::text || clock_timestamp()::text), 1, 7))`;

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			// The table of the cases is owned outside this repository, so the planner has nothing to do for it and the column is
			// added by hand, only when it is not there. The default is evaluated for every row that is already in the table, so
			// each case made before gets an ID of its own, and it stays for a row the bot did not write.
			rawSql({
				id: 'column.ModerationAction.hash',
				label: 'Add the ID of a case',
				summary: 'Adds column "hash" to "ModerationAction" when it does not have it, with an ID for the cases that are there',
				operationClass: 'additive',
				target,
				precheck: [],
				execute: [
					{
						description: 'add the column, with an ID for every case that is there',
						sql: `ALTER TABLE "public"."ModerationAction" ADD COLUMN IF NOT EXISTS "hash" text NOT NULL DEFAULT ${hashExpression}`,
						params: []
					}
				],
				postcheck: [
					{
						description: 'verify column "hash" exists',
						sql: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ModerationAction' AND column_name = 'hash') AS "result"`,
						params: []
					}
				]
			}),
			// Eight characters make 6 * 16^7 IDs, so two of the cases that are there may have got the same one. The oldest case
			// keeps its ID and the others get another until none is left, which the unique index below needs.
			rawSql({
				id: 'data.ModerationAction.hash-duplicates',
				label: 'Give a new ID to a case that has the ID of another',
				summary: 'Replaces the "hash" of the cases that share it, but the oldest one',
				operationClass: 'data',
				target,
				precheck: [],
				execute: [
					{
						description: 'replace the repeated IDs until there is none',
						sql: `DO $$
DECLARE replaced integer;
BEGIN
  LOOP
    UPDATE "public"."ModerationAction" AS target
    SET "hash" = ${hashExpression}
    FROM (
      SELECT "guild_id", "id", row_number() OVER (PARTITION BY "hash" ORDER BY "created_at", "guild_id", "id") AS "position"
      FROM "public"."ModerationAction"
    ) AS ranked
    WHERE target."guild_id" = ranked."guild_id" AND target."id" = ranked."id" AND ranked."position" > 1;
    GET DIAGNOSTICS replaced = ROW_COUNT;
    EXIT WHEN replaced = 0;
  END LOOP;
END
$$`,
						params: []
					}
				],
				postcheck: [
					{
						description: 'verify no ID is shared',
						sql: `SELECT NOT EXISTS (SELECT 1 FROM "public"."ModerationAction" GROUP BY "hash" HAVING count(*) > 1) AS "result"`,
						params: []
					}
				]
			}),
			rawSql({
				id: 'index.ModerationAction.ModerationAction_hash_key',
				label: 'Keep the ID of a case unique',
				summary: 'Creates unique index "ModerationAction_hash_key" on "ModerationAction" when it does not have it',
				operationClass: 'additive',
				target: {
					id: 'postgres',
					details: { schema: 'public', objectType: 'index', name: 'ModerationAction_hash_key', table: 'ModerationAction' }
				},
				precheck: [],
				execute: [
					{
						description: 'create unique index "ModerationAction_hash_key"',
						sql: `CREATE UNIQUE INDEX IF NOT EXISTS "ModerationAction_hash_key" ON "public"."ModerationAction" ("hash")`,
						params: []
					}
				],
				postcheck: [
					{
						description: 'verify index "ModerationAction_hash_key" exists',
						sql: 'SELECT (to_regclass($1)) IS NOT NULL AS "result"',
						params: ['"public"."ModerationAction_hash_key"']
					}
				]
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
