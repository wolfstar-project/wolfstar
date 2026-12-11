#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/285803e649ca0ec28348b264cd14f13bcb77504d9ea80217abc31ba6bb22fd5d/contract';
import startContract from '../../snapshots/285803e649ca0ec28348b264cd14f13bcb77504d9ea80217abc31ba6bb22fd5d/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/eca0e019fc9a1f95e7e0efde32083d9c24eb427a7b84203f938e322df72834f5/contract';
import endContract from '../../snapshots/eca0e019fc9a1f95e7e0efde32083d9c24eb427a7b84203f938e322df72834f5/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, rawSql } from '@prisma/orm-postgres/migration';

const target = { id: 'postgres', details: { schema: 'public', objectType: 'table', name: 'ModerationAction' } } as const;

/**
 * An ID of a case: a letter from `a` to `f`, then seven characters of hexadecimal. It is written the way Postgres prints a
 * default back, since the check at the end of a migration compares the text of the contract with the one of the database.
 */
const hashExpression = `(chr((97 + (floor((random() * (6)::double precision)))::integer)) || substr(md5(((random())::text || (clock_timestamp())::text)), 1, 7))`;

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
			// keeps its ID and the others get another until none is left, which the unique constraint below needs.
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
			// The contract says `@@unique`, which the check at the end of the migration looks for as a constraint: a unique index
			// of the same name does not satisfy it. A unique index a database already has under that name is turned into the
			// constraint, which keeps it.
			rawSql({
				id: 'constraint.ModerationAction.ModerationAction_hash_key',
				label: 'Keep the ID of a case unique',
				summary: 'Adds unique constraint "ModerationAction_hash_key" on "ModerationAction" when it does not have it',
				operationClass: 'additive',
				target: {
					id: 'postgres',
					details: { schema: 'public', objectType: 'unique', name: 'ModerationAction_hash_key', table: 'ModerationAction' }
				},
				precheck: [],
				execute: [
					{
						description: 'add unique constraint "ModerationAction_hash_key"',
						sql: `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ModerationAction_hash_key' AND conrelid = '"public"."ModerationAction"'::regclass
  ) THEN
    IF to_regclass('"public"."ModerationAction_hash_key"') IS NOT NULL THEN
      ALTER TABLE "public"."ModerationAction" ADD CONSTRAINT "ModerationAction_hash_key" UNIQUE USING INDEX "ModerationAction_hash_key";
    ELSE
      ALTER TABLE "public"."ModerationAction" ADD CONSTRAINT "ModerationAction_hash_key" UNIQUE ("hash");
    END IF;
  END IF;
END
$$`,
						params: []
					}
				],
				postcheck: [
					{
						description: 'verify constraint "ModerationAction_hash_key" exists',
						sql: `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ModerationAction_hash_key' AND contype = 'u' AND conrelid = '"public"."ModerationAction"'::regclass) AS "result"`,
						params: []
					}
				]
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
