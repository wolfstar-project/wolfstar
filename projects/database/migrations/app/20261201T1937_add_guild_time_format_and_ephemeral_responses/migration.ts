#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/b53d0adc3b93d7d7f8f69f057f769f05557200e264df0a69c90e84cfbd00e00e/contract';
import endContract from '../../snapshots/b53d0adc3b93d7d7f8f69f057f769f05557200e264df0a69c90e84cfbd00e00e/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/54d3e088f3f67da640a8331c17e21253989ca650dd529e7c64baef626fb45cb4/contract';
import startContract from '../../snapshots/54d3e088f3f67da640a8331c17e21253989ca650dd529e7c64baef626fb45cb4/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, rawSql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		const column = (name: string, label: string, definition: string) =>
			rawSql({
				id: `column.Guild.${name}`,
				label,
				summary: `Adds column "${name}" to "Guild" when it does not have it`,
				operationClass: 'additive',
				target: { id: 'postgres', details: { schema: 'public', objectType: 'table', name: 'Guild' } },
				precheck: [],
				execute: [
					{
						description: 'add the column, with its default for the guilds that are there',
						sql: `ALTER TABLE "public"."Guild" ADD COLUMN IF NOT EXISTS "${name}" ${definition}`,
						params: []
					}
				],
				postcheck: [
					{
						description: `verify column "${name}" exists`,
						sql: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Guild' AND column_name = '${name}') AS "result"`,
						params: []
					}
				]
			});

		// The table of the guilds is owned outside this repository, so the planner has nothing to do for it and the columns
		// are added by hand, only when they are not there.
		return [
			column('time_format', 'Add the format of the timestamps of a guild', `text DEFAULT 'ShortDateTime' NOT NULL`),
			column('ephemeral_responses', 'Add the switch for private responses of a guild', 'boolean DEFAULT false NOT NULL')
		];
	}
}

MigrationCLI.run(import.meta.url, M);
