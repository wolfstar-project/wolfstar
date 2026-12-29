#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/82c9aaf02ee3ed1704fb6208e4e13f325abc84420fbbbfdfe31fdc7553502a88/contract';
import startContract from '../../snapshots/82c9aaf02ee3ed1704fb6208e4e13f325abc84420fbbbfdfe31fdc7553502a88/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/f8608bcd68bb0570681313ad12c501618b2a1d9454001badcea749a5bf920100/contract';
import endContract from '../../snapshots/f8608bcd68bb0570681313ad12c501618b2a1d9454001badcea749a5bf920100/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'GuildLogsOptions',
				column: col('webhooks', 'bool', {
					notNull: true,
					default: lit(false),
					codecRef: { codecId: 'pg/bool@1' }
				})
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
