import { container } from '@wolfstar/http-framework';
import type { Database } from 'wolfstar-database';
import { createDatabase } from 'wolfstar-database/client';

/** Makes the client of the database of `DATABASE_URL`, `container.prisma`. */
export function setupDatabase() {
	container.prisma = createDatabase(process.env.DATABASE_URL ?? '');
}

declare module '@sapphire/pieces' {
	interface Container {
		prisma: Database;
	}
}
