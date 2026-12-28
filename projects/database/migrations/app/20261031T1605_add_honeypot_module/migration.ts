#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/6ba37441dc8da85d009e2e597d9220ea692bb9b0664d8c12ecf35412c00da40c/contract';
import endContract from '../../snapshots/6ba37441dc8da85d009e2e597d9220ea692bb9b0664d8c12ecf35412c00da40c/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/ae0da3e6627269f3d13ec6ba490c0a9c4aa594c0a68bf680951ea846cdc5cc0f/contract';
import startContract from '../../snapshots/ae0da3e6627269f3d13ec6ba490c0a9c4aa594c0a68bf680951ea846cdc5cc0f/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, rawSql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			// The table of the modules is owned outside this repository, so the planner has nothing to do for it and the column
			// is added by hand. It is only added when it is not there: the migrations of the website may add it first.
			rawSql({
				id: 'column.Modules.honeypot',
				label: 'Add the switch of the module of the honeypot',
				summary: 'Adds column "honeypot" to "Modules" when it does not have it',
				operationClass: 'additive',
				target: { id: 'postgres', details: { schema: 'public', objectType: 'table', name: 'Modules' } },
				precheck: [],
				execute: [
					{
						description: 'add the column, on for the guilds that are there',
						sql: `ALTER TABLE "public"."Modules" ADD COLUMN IF NOT EXISTS "honeypot" bool NOT NULL DEFAULT true`,
						params: []
					}
				],
				postcheck: [
					{
						description: 'verify column "honeypot" exists',
						sql: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Modules' AND column_name = 'honeypot') AS "result"`,
						params: []
					}
				]
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
