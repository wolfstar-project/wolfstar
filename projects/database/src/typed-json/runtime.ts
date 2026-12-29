import type { SqlRuntimeExtensionDescriptor } from '@prisma/orm-family-sql/runtime';
import { codecDescriptors } from './codec.js';
import { typedJsonPack } from './pack.js';

/**
 * The extension as the client takes it.
 */
export const typedJsonRuntime: SqlRuntimeExtensionDescriptor<'postgres'> = {
	kind: 'extension',
	id: typedJsonPack.id,
	version: typedJsonPack.version,
	familyId: 'sql',
	targetId: 'postgres',
	types: { codecTypes: { codecDescriptors: [...codecDescriptors] } },
	codecs: () => [...codecDescriptors],
	create: () => ({ familyId: 'sql', targetId: 'postgres' })
};
