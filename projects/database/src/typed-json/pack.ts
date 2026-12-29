import type { SqlControlExtensionDescriptor } from '@prisma/orm-family-sql/family/control';
import { TypedJsonCodecId, codecDescriptors } from './codec.js';

/**
 * The types of the namespace `PrismaJson` (`settings/types.ts`) a column can have: `typed.AppealAnswers` in
 * `contract.prisma` is a `jsonb` column that holds a `PrismaJson.AppealAnswers`.
 */
const JsonTypes = [
	'AntiNukeIncidentEntries',
	'AppealAnswers',
	'AppealFormQuestions',
	'AuditEventChanges',
	'AutoModerationRuleEscalation',
	'AutoModerationRuleOptions',
	'MessageHistoryMessages',
	'ModerationCaseEditChanges',
	'PermissionNodeEntries',
	'UniqueRoleSetEntries'
] as const;

/**
 * One constructor for each type and not one that takes its name: an argument has to be a parameter of the data type, and
 * `jsonb` has none.
 */
const typeConstructors = Object.fromEntries(
	JsonTypes.map((name) => [
		name,
		{
			kind: 'typeConstructor' as const,
			output: { codecId: TypedJsonCodecId, typeParams: { tsType: `PrismaJson.${name}` } }
		}
	])
);

/**
 * What the control plane and the runtime share. The ID and the version are the ones of the package this replaces, since
 * every stored contract has them.
 */
export const typedJsonPack: Omit<SqlControlExtensionDescriptor<'postgres'>, 'create'> = {
	kind: 'extension',
	id: 'typed-json',
	familyId: 'sql',
	targetId: 'postgres',
	version: '0.1.0',
	authoring: { type: { typed: typeConstructors } },
	types: {
		codecTypes: {
			codecDescriptors: [...codecDescriptors],
			// The contract and its snapshots import it from different directories, so it is a name of `imports` in package.json:
			import: { package: '#typed-json/codec-types', named: 'CodecTypes', alias: 'TypedJsonTypes' }
		}
	}
};
