#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/4fc492811c945b2809cbfb0ae584ed53e7afd759bea59812e36a12a64b2e680c/contract';
import startContract from '../../snapshots/4fc492811c945b2809cbfb0ae584ed53e7afd759bea59812e36a12a64b2e680c/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/6cf4bf09ea39ff799860c9ec08c698ac96f181bde7d9bb4bbeed70f0205642bf/contract';
import endContract from '../../snapshots/6cf4bf09ea39ff799860c9ec08c698ac96f181bde7d9bb4bbeed70f0205642bf/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, rawSql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			// The table of the moderation settings is owned outside this repository, so the planner has nothing to do for it and
			// the column is added by hand. It is only added when it is not there: the migrations of the website may add it first.
			rawSql({
				id: 'column.GuildModeration.lockdown_channels',
				label: 'Add the channels a lockdown locks together',
				summary: 'Adds column "lockdown_channels" to "GuildModeration" when it does not have it',
				operationClass: 'additive',
				target: { id: 'postgres', details: { schema: 'public', objectType: 'table', name: 'GuildModeration' } },
				precheck: [],
				execute: [
					{
						description: 'add the column, empty for the guilds that are there',
						sql: `ALTER TABLE "public"."GuildModeration" ADD COLUMN IF NOT EXISTS "lockdown_channels" int8[] NOT NULL DEFAULT '{}'::int8[]`,
						params: []
					}
				],
				postcheck: [
					{
						description: 'verify column "lockdown_channels" exists',
						sql: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'GuildModeration' AND column_name = 'lockdown_channels') AS "result"`,
						params: []
					}
				]
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
