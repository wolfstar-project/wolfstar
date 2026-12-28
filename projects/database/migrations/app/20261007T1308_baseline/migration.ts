#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/02c6e12061230e66e565680512684ee3ac6e89640c835c7b21e415d822cce720/contract';
import endContract from '../../snapshots/02c6e12061230e66e565680512684ee3ac6e89640c835c7b21e415d822cce720/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<never, End> {
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createSchema({ schema: 'public' }),
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'GuildAutoModerationHardAction',
				members: ['VoiceKick', 'Warning', 'Timeout', 'Mute', 'Kick', 'Softban', 'Ban']
			}),
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'ModerationActionType',
				members: [
					'AddRole',
					'RemoveRole',
					'Nickname',
					'AddWarning',
					'RemoveWarning',
					'Timeout',
					'TimeoutEnd',
					'Kick',
					'Softban',
					'Ban',
					'Unban'
				]
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
