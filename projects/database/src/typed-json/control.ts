import type { SqlControlExtensionDescriptor } from '@prisma/orm-family-sql/family/control';
import { typedJsonPack } from './pack.js';

/**
 * The extension as `prisma.config.ts` takes it. `jsonb` is a type of Postgres, so it has nothing to install.
 */
export const typedJsonControl: SqlControlExtensionDescriptor<'postgres'> = {
	...typedJsonPack,
	create: () => ({ familyId: 'sql', targetId: 'postgres' })
};
