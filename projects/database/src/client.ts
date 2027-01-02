// Validates the environment and fills `process.env` before `DATABASE_URL` is read:
import 'varlock/auto-load';
import type { SqlMiddleware } from '@prisma/orm-family-sql/runtime';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import type { Contract } from './generated/prisma/contract.js';
import contractJson from './generated/prisma/contract.json' with { type: 'json' };
import { typedJsonRuntime } from './typed-json/runtime.js';

/**
 * How long a connection of the pool stays open unused before it is closed.
 *
 * @remarks The default of the runtime (30 seconds) is shorter than the gap between most commands and between the runs
 * of the tasks that poll every minute, so they kept opening new connections: 32ms each at the median and 336ms at the
 * 95th percentile on Railway, where a query on an open one takes 2ms.
 */
const PoolIdleTimeout = 10 * 60 * 1000;

/**
 * Refuses a `DELETE` or an `UPDATE` without a `WHERE` before it reaches the database. The ORM does it by itself, the SQL
 * builder (`db.sql`) does not since Prisma 8.0 removed `lints()`. The text of a raw query is not read.
 */
const requireWhere: SqlMiddleware = {
	name: 'require-where',
	familyId: 'sql',
	async beforeEncode({ ast }) {
		if ((ast?.kind === 'delete' || ast?.kind === 'update') && ast.where === undefined) {
			throw new Error(`Refused ${ast.kind === 'delete' ? 'a DELETE' : 'an UPDATE'} without a WHERE: it would reach every row of the table.`);
		}
	}
};

/**
 * Makes the client of a database, which connects with its first query.
 *
 * @remarks Nothing is made when this entry is imported: a Worker only knows the address of its database once it handles
 * a request.
 */
export function createDatabase(url: string) {
	return postgres({
		url,
		poolOptions: { idleTimeoutMillis: PoolIdleTimeout },
		contract: contractFromJson<Contract>(contractJson),
		extensions: [typedJsonRuntime],
		middleware: [requireWhere]
	});
}
