#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/7a0b8bc199bdd48223c9017b8ce94e7b269affc948a09b703e3b7908345edbfd/contract';
import startContract from '../../snapshots/7a0b8bc199bdd48223c9017b8ce94e7b269affc948a09b703e3b7908345edbfd/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/d6d8540ad751a1d411d348880cd6355b4deeb01dbfe4552716109614f4ab6817/contract';
import endContract from '../../snapshots/d6d8540ad751a1d411d348880cd6355b4deeb01dbfe4552716109614f4ab6817/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'Phishing'
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
