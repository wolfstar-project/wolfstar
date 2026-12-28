#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/d74cf455aa41d4f0d943eff6b0c9b43407922d543715f3ba9d3765bc8aa8049c/contract';
import endContract from '../../snapshots/d74cf455aa41d4f0d943eff6b0c9b43407922d543715f3ba9d3765bc8aa8049c/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/aa2e5341fdf3086de6b20de03f5b0198cd079238e40aa862a4be02ebdfbb62d7/contract';
import startContract from '../../snapshots/aa2e5341fdf3086de6b20de03f5b0198cd079238e40aa862a4be02ebdfbb62d7/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, rawSql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			// The table of the moderation settings is owned outside this repository, so the planner has nothing to do for it and
			// the column is added by hand. It is only added when it is not there: the migrations of the website may add it first.
			rawSql({
				id: 'column.GuildModeration.confirm_recent_minutes',
				label: 'Add the setting that asks to confirm a punishment when the member has a recent case',
				summary: 'Adds column "confirm_recent_minutes" to "GuildModeration" when it does not have it',
				operationClass: 'additive',
				target: { id: 'postgres', details: { schema: 'public', objectType: 'table', name: 'GuildModeration' } },
				precheck: [],
				execute: [
					{
						description: 'add the column, 0 (never asking) for the guilds that are there',
						sql: `ALTER TABLE "public"."GuildModeration" ADD COLUMN IF NOT EXISTS "confirm_recent_minutes" int4 NOT NULL DEFAULT 0`,
						params: []
					}
				],
				postcheck: [
					{
						description: 'verify column "confirm_recent_minutes" exists',
						sql: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'GuildModeration' AND column_name = 'confirm_recent_minutes') AS "result"`,
						params: []
					}
				]
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
