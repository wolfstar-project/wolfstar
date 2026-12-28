#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/13f792a547ac32bf0f831749bfdc0a07570b9b45e42e33eed954990fe710e3f2/contract';
import startContract from '../../snapshots/13f792a547ac32bf0f831749bfdc0a07570b9b45e42e33eed954990fe710e3f2/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/9a083f4050af5eea2a57ebcc758330c0e1a08eebf388cf3c99a3423127791502/contract';
import endContract from '../../snapshots/9a083f4050af5eea2a57ebcc758330c0e1a08eebf388cf3c99a3423127791502/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [this.dropTable({ schema: 'public', table: 'GuildGreetings' }), this.dropTable({ schema: 'public', table: 'GuildRoleMessage' })];
	}
}

MigrationCLI.run(import.meta.url, M);
