#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/d74cf455aa41d4f0d943eff6b0c9b43407922d543715f3ba9d3765bc8aa8049c/contract';
import startContract from '../../snapshots/d74cf455aa41d4f0d943eff6b0c9b43407922d543715f3ba9d3765bc8aa8049c/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/1691678409b72de1ba5083255c83fcaff1446bcf50266bf378b62e0ce8f3c9ab/contract';
import endContract from '../../snapshots/1691678409b72de1ba5083255c83fcaff1446bcf50266bf378b62e0ce8f3c9ab/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'Polls'
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
