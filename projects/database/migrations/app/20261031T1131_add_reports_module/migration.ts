#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/ae0da3e6627269f3d13ec6ba490c0a9c4aa594c0a68bf680951ea846cdc5cc0f/contract';
import endContract from '../../snapshots/ae0da3e6627269f3d13ec6ba490c0a9c4aa594c0a68bf680951ea846cdc5cc0f/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/53e3c3fe814ed088232bf4e67fb459fd90289d61b699c570763e6c8e1530e55e/contract';
import startContract from '../../snapshots/53e3c3fe814ed088232bf4e67fb459fd90289d61b699c570763e6c8e1530e55e/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, rawSql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			// The table of the modules is owned outside this repository, so the planner has nothing to do for it and the column
			// is added by hand. It is only added when it is not there: the migrations of the website may add it first.
			rawSql({
				id: 'column.Modules.reports',
				label: 'Add the switch of the module of the reports',
				summary: 'Adds column "reports" to "Modules" when it does not have it',
				operationClass: 'additive',
				target: { id: 'postgres', details: { schema: 'public', objectType: 'table', name: 'Modules' } },
				precheck: [],
				execute: [
					{
						description: 'add the column, on for the guilds that are there',
						sql: `ALTER TABLE "public"."Modules" ADD COLUMN IF NOT EXISTS "reports" bool NOT NULL DEFAULT true`,
						params: []
					}
				],
				postcheck: [
					{
						description: 'verify column "reports" exists',
						sql: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Modules' AND column_name = 'reports') AS "result"`,
						params: []
					}
				]
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
