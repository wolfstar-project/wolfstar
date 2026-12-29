#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/3f8b94c74fa7e1036efa1206cccdf621fffea059b84449dfef4776fc894d070f/contract';
import endContract from '../../snapshots/3f8b94c74fa7e1036efa1206cccdf621fffea059b84449dfef4776fc894d070f/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/e15a9e01b9bfae09c9c25374911fa444d1b527cea0e82369722242cfb0182de2/contract';
import startContract from '../../snapshots/e15a9e01b9bfae09c9c25374911fa444d1b527cea0e82369722242cfb0182de2/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationHardAction',
				value: 'None'
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
