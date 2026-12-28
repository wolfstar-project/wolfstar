#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/82d8658eeffa9d51c0ff0b8d9bfdbc39db9ed046e0a5424eb645e96112703e58/contract';
import startContract from '../../snapshots/82d8658eeffa9d51c0ff0b8d9bfdbc39db9ed046e0a5424eb645e96112703e58/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/c1186a3b8accbb6df07560e50d6fb1a1ffd68e2a06fbf6099a88bde906900869/contract';
import endContract from '../../snapshots/c1186a3b8accbb6df07560e50d6fb1a1ffd68e2a06fbf6099a88bde906900869/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationAttachments' }),
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationCapitals' }),
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationInvites' }),
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationLinks' }),
			// The overrides reference the mentions, so they go first:
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationMentionsOverrides' }),
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationMentions' }),
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationNewlines' }),
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationNoMentionSpam' }),
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationWords' }),
			this.dropTable({ schema: 'public', table: 'GuildAutoModerationZalgo' })
		];
	}
}

MigrationCLI.run(import.meta.url, M);
