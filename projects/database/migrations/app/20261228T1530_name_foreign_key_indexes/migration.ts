#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/283d7400d531ffe291f349d9efbf92a77ec95a36a6aab9edb94ac7cbd34e846b/contract';
import endContract from '../../snapshots/283d7400d531ffe291f349d9efbf92a77ec95a36a6aab9edb94ac7cbd34e846b/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/ecff3b5eea11ee1e1314399961872538cbe2b45c72eb6ab7bd8ce21fa2c125f5/contract';
import startContract from '../../snapshots/ecff3b5eea11ee1e1314399961872538cbe2b45c72eb6ab7bd8ce21fa2c125f5/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [];
	}
}

MigrationCLI.run(import.meta.url, M);
