import { container } from '@wolfstar/http-framework';
import type { Database } from 'wolfstar-database';
import { db } from 'wolfstar-database/client';

container.prisma = db;

declare module '@sapphire/pieces' {
	interface Container {
		prisma: Database;
	}
}
