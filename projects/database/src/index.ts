import type { createDatabase } from './client.js';
import type { Contract, Models } from './generated/prisma/contract.js';

/**
 * The client of the database. `createDatabase` of `wolfstar-database/client` makes it, apart from this entry so that what
 * only needs the types, the constants or the queries does not load the runtime of Prisma, which takes seconds.
 */
export type Database = ReturnType<typeof createDatabase>;

export type { Contract, Models };

export { convertLegacyAutomodRules } from './legacy/automod.js';
export * from './legacy/migrate.js';
export * from './legacy/storage.js';
export { LegacyValueError, type LegacyRow } from './legacy/types.js';
export * from './settings/automod/storage.js';
export * from './settings/appeals/forms.js';
export * from './settings/appeals/requests.js';
export * from './settings/appeals/storage.js';
export * from './settings/appeals/types.js';
export * from './settings/automod/types.js';
export * from './settings/cases/hash.js';
export * from './settings/cases/storage.js';
export * from './settings/cases/types.js';
export * from './settings/cleanup/storage.js';
export * from './settings/cleanup/types.js';
export * from './settings/histories/storage.js';
export * from './settings/messages/storage.js';
export * from './settings/messages/types.js';
export * from './settings/nicknames/storage.js';
export * from './settings/reasons/storage.js';
export * from './settings/roles/storage.js';
export * from './settings/warnings/storage.js';
export * from './settings/columns.js';
export * from './settings/access.js';
export * from './settings/permissions.js';
export * from './settings/constants.js';
export * from './settings/antinuke/storage.js';
export * from './settings/antinuke/types.js';
export * from './settings/antiraid/types.js';
export * from './settings/honeypot/storage.js';
export * from './settings/removals/storage.js';
export * from './settings/reports/storage.js';
export * from './settings/reports/types.js';
export * from './settings/storage.js';
export * from './settings/time.js';
export * from './settings/types.js';
export * from './settings/verification/carry.js';
export * from './settings/verification/members.js';
export * from './settings/verification/requests.js';
export * from './settings/verification/rule-types.js';
export * from './settings/verification/rules.js';
export * from './settings/verification/stages.js';
export * from './settings/verification/types.js';
export * from './settings/verification/validation.js';
