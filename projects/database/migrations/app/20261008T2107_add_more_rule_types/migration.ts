#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/5fbb2b9a726801384737be9e14598ef5fbc3a825f3dab271ff3080c91690c046/contract';
import startContract from '../../snapshots/5fbb2b9a726801384737be9e14598ef5fbc3a825f3dab271ff3080c91690c046/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/eaa7aabb9720a6d9cacd3e761ac3fc511d9bc58864c8d98d992ffe38cf6667db/contract';
import endContract from '../../snapshots/eaa7aabb9720a6d9cacd3e761ac3fc511d9bc58864c8d98d992ffe38cf6667db/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'Duplicates'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'Characters'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'Emojis'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'MessageSpam'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'ImageSpam'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'LinksCooldown'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'MassMentions'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'MentionsCooldown'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'Spoilers'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'MaskedLinks'
			}),
			this.addNativeEnumValue({
				schema: 'public',
				typeName: 'GuildAutoModerationRuleType',
				value: 'StickersCooldown'
			})
		];
	}
}

MigrationCLI.run(import.meta.url, M);
