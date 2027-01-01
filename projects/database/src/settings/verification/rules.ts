import type { Snowflake } from 'discord-api-types/v10';
import type { Database, Models } from '../../index.js';
import { parseTimestamp } from '../time.js';
import type { JoinGuardSharedBanSource, VerificationRule } from './rule-types.js';

type Orm = Pick<Database['orm'], 'public'>;
type RuleRow = Omit<Models.public_GuildVerificationRule, 'guild'>;

function toSnowflake(value: bigint | null) {
	return value === null ? null : String(value);
}

function toRule(row: RuleRow): VerificationRule {
	return {
		id: String(row.id),
		guildId: String(row.guildId),
		name: row.name,
		enabled: row.enabled,
		accountAgeMax: row.accountAgeMax,
		defaultAvatar: row.defaultAvatar,
		generatedName: row.generatedName,
		nameContains: row.nameContains,
		unverifiedBot: row.unverifiedBot,
		verify: row.verify,
		roleId: toSnowflake(row.roleId),
		directMessage: row.directMessage,
		alertChannelId: toSnowflake(row.alertChannelId),
		hardAction: row.hardAction,
		createdAt: parseTimestamp(row.createdAt)
	};
}

/**
 * Reads the rules of the verification of a guild, oldest first.
 * @param orm The ORM surface to read through.
 * @param guildId The guild's ID.
 */
export async function fetchVerificationRules(orm: Orm, guildId: Snowflake): Promise<Array<VerificationRule>> {
	const rows = await orm.public.GuildVerificationRule.where({ guildId: BigInt(guildId) }).all();
	return rows.map((row) => toRule(row)).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

/**
 * Records an account a guild banned for raiding or scamming on the shared ban list, once per case.
 * @param db The database to write through.
 * @param data The ban: who, where, the case and what banned them.
 */
export async function recordJoinGuardSharedBan(
	db: Database,
	data: { guildId: Snowflake; userId: Snowflake; caseId: number; source: JoinGuardSharedBanSource }
): Promise<void> {
	await db.orm.public.JoinGuardSharedBan.createAndCount(
		[{ guildId: BigInt(data.guildId), userId: BigInt(data.userId), caseId: data.caseId, source: data.source }],
		{ onConflict: 'skip' }
	);
}

/**
 * Forgets a role that was deleted in the rules and the stages of the verification of a guild that give it.
 * @returns How many rules and stages gave it.
 */
export function clearVerificationRoles(db: Database, guildId: Snowflake, roleId: Snowflake): Promise<number> {
	const criteria = { guildId: BigInt(guildId), roleId: BigInt(roleId) };
	return db.transaction(async (tx) => {
		const rules = await tx.orm.public.GuildVerificationRule.where(criteria).updateAndCount({ roleId: null });
		const stages = await tx.orm.public.GuildVerificationStage.where(criteria).updateAndCount({ roleId: null });
		return Number(rules) + Number(stages);
	});
}

/**
 * Forgets a channel that was deleted in the rules of the verification of a guild that alert in it.
 * @returns How many rules alerted in it.
 */
export async function clearVerificationRuleAlertChannel(db: Database, guildId: Snowflake, channelId: Snowflake): Promise<number> {
	return Number(
		await db.orm.public.GuildVerificationRule.where({ guildId: BigInt(guildId), alertChannelId: BigInt(channelId) }).updateAndCount({
			alertChannelId: null
		})
	);
}
