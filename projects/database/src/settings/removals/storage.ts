import type { Snowflake } from 'discord-api-types/v10';
import type { Database, Models } from '../../index.js';
import { formatTimestamp, parseTimestamp } from '../time.js';

type Orm = Database['orm'];

/**
 * A guild the bot was removed from, whose data waits to be deleted.
 */
export interface GuildRemoval {
	readonly guildId: Snowflake;
	/**
	 * When the bot was removed or, for a removal nobody saw, when it was found out.
	 */
	readonly removedAt: number;
}

/**
 * What the deletion of a guild leaves for the caller to clean up out of the database.
 */
export interface DeletedGuildData {
	/**
	 * The numbers of the cases that had a duration, which may have a scheduled job that undoes them.
	 */
	readonly temporaryCaseIds: Array<number>;
}

function toTimestamp(milliseconds: number) {
	return formatTimestamp(milliseconds) as Models.public_GuildRemoval['removedAt'];
}

/**
 * Records that the bot was removed from a guild. A removal that was recorded before is replaced: the bot was in the
 * guild until now, so the time starts over.
 */
export async function recordGuildRemoval(orm: Orm, guildId: Snowflake, removedAt = Date.now()): Promise<void> {
	const columns = { removedAt: toTimestamp(removedAt) };
	await orm.public.GuildRemoval.upsert({ create: { guildId: BigInt(guildId), ...columns }, update: columns });
}

/**
 * Records a removal that was found out later. One that is already recorded keeps its date.
 */
export async function recordMissedGuildRemoval(orm: Orm, guildId: Snowflake, foundAt: number): Promise<void> {
	const id = BigInt(guildId);
	await orm.public.GuildRemoval.upsert({ create: { guildId: id, removedAt: toTimestamp(foundAt) }, update: { guildId: id } });
}

/**
 * Forgets the removal of a guild the bot is in again, so its data stays.
 * @returns Whether a removal was recorded.
 */
export async function forgetGuildRemoval(orm: Orm, guildId: Snowflake): Promise<boolean> {
	const count = await orm.public.GuildRemoval.where({ guildId: BigInt(guildId) }).deleteAndCount();
	return Number(count) > 0;
}

/**
 * Reads every recorded removal, the oldest first.
 */
export async function fetchGuildRemovals(orm: Orm): Promise<Array<GuildRemoval>> {
	const rows = await orm.public.GuildRemoval.orderBy((row) => row.removedAt.asc()).all();
	return rows.map((row) => ({ guildId: String(row.guildId), removedAt: parseTimestamp(row.removedAt) }));
}

/**
 * Reads the ID of every guild the database holds data of. The command logs have no relation to the guild, so a guild
 * may have them without a `Guild` row. Every other table with data {@linkcode deleteGuildData} deletes needs that row.
 */
export async function fetchStoredGuildIds(db: Database): Promise<Array<Snowflake>> {
	const plan = db.raw.sql`SELECT "id" AS "guildId" FROM "public"."Guild" UNION SELECT "guild_id" FROM "public"."CommandLog"`
		.returnsRow({ guildId: 'pg/int8@1' })
		.build();
	const rows = await db.runtime().query(plan);
	return rows.map((row) => String(row.guildId));
}

/**
 * Deletes the data of a guild whose removal was recorded before a date, in one transaction: all of it goes, or none.
 *
 * @remarks
 *
 * The recorded removal is deleted first, on the condition that it is still there and still old enough. When the bot was
 * invited back meanwhile the row is gone (or newer) and nothing is deleted.
 *
 * The order matters. The cases and the sticky roles refuse the deletion of the `Guild` row they reference, so they go
 * before it. The command logs reference nothing. Every other table goes with the `Guild` row, by cascade.
 *
 * What is kept out of the database is cleaned up by `beforeCommit`. When that fails everything is rolled back, the
 * removal included, so a later run finds the guild again and nothing is left behind. It also has to make sure that the
 * bot is still out of the guild, and throw otherwise: {@linkcode forgetGuildRemoval} waits for this transaction, so a bot
 * that is invited back meanwhile does not stop it.
 *
 * What stays: `AuditEvent`, one hash chain for every guild, which a missing row would break; `JoinGuardSharedBan`, which
 * the join guard of the other guilds reads; and `LegacyMigratedGuild`, without which the next start of the bot would
 * import the guild again from the legacy tables.
 *
 * @param db The database to write through.
 * @param guildId The guild's ID.
 * @param before The date the removal has to be recorded before, in milliseconds.
 * @param beforeCommit Cleans up out of the database, once everything is deleted and before that is final.
 * @returns Whether the data was deleted, `false` when there was no such removal.
 */
export async function deleteGuildData(
	db: Database,
	guildId: Snowflake,
	before: number,
	beforeCommit: (data: DeletedGuildData) => Promise<void>
): Promise<boolean> {
	const id = BigInt(guildId);
	return db.transaction(async (tx) => {
		const { GuildRemoval, ModerationAction, StickyRole, CommandLog, Guild } = tx.orm.public;

		const claimed = await GuildRemoval.where({ guildId: id })
			.where((row) => row.removedAt.lt(toTimestamp(before)))
			.deleteAndCount();
		if (Number(claimed) === 0) {
			return false;
		}

		const cases = await ModerationAction.where({ guildId: id })
			.where((row) => row.duration.gt(0))
			.select('id')
			.all();

		await ModerationAction.where({ guildId: id }).deleteAndCount();
		await StickyRole.where({ guildId: id }).deleteAndCount();
		await CommandLog.where({ guildId: id }).deleteAndCount();
		await Guild.where({ id }).deleteAndCount();

		await beforeCommit({ temporaryCaseIds: cases.map((entry) => entry.id) });
		return true;
	});
}
