#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/5fbb2b9a726801384737be9e14598ef5fbc3a825f3dab271ff3080c91690c046/contract';
import endContract from '../../snapshots/5fbb2b9a726801384737be9e14598ef5fbc3a825f3dab271ff3080c91690c046/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/d6d8540ad751a1d411d348880cd6355b4deeb01dbfe4552716109614f4ab6817/contract';
import startContract from '../../snapshots/d6d8540ad751a1d411d348880cd6355b4deeb01dbfe4552716109614f4ab6817/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'Stickers'
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
