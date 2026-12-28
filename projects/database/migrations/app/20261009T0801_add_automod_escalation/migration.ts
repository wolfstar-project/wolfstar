#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/14f955e0eb211cb7dbb35df9fbbcb3cf6800acf980e49e0d96ad661ee08cb849/contract';
import endContract from '../../snapshots/14f955e0eb211cb7dbb35df9fbbcb3cf6800acf980e49e0d96ad661ee08cb849/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/eaa7aabb9720a6d9cacd3e761ac3fc511d9bc58864c8d98d992ffe38cf6667db/contract';
import startContract from '../../snapshots/eaa7aabb9720a6d9cacd3e761ac3fc511d9bc58864c8d98d992ffe38cf6667db/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, lit } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addColumn({
				schema: 'public',
				table: 'GuildAutoModerationRule',
				column: col('escalation', '"jsonb"', {
					notNull: true,
					default: fn("'[]'::jsonb"),
					codecRef: {
						codecId: 'typed/json@1',
						typeParams: { tsType: 'PrismaJson.AutoModerationRuleEscalation' }
					}
				})
			}),
			this.addColumn({
				schema: 'public',
				table: 'GuildAutoModerationRule',
				column: col('escalation_duration', 'int4', {
					notNull: true,
					default: lit(86400000),
					codecRef: { codecId: 'pg/int4@1' }
				})
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
