#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/3f8b94c74fa7e1036efa1206cccdf621fffea059b84449dfef4776fc894d070f/contract';
import startContract from '../../snapshots/3f8b94c74fa7e1036efa1206cccdf621fffea059b84449dfef4776fc894d070f/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/eb742d9211db640b192a1feea84979549aa6d1bb1595d12fc4085b816bb148c1/contract';
import endContract from '../../snapshots/eb742d9211db640b192a1feea84979549aa6d1bb1595d12fc4085b816bb148c1/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'MessageDuplicates'
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
