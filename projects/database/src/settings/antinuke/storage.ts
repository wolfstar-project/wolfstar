import { and } from '@prisma/orm-postgres/orm-client';
import type { Snowflake } from 'discord-api-types/v10';
import { withoutNulls } from '../lists.js';
import type { Database, Models } from '../../index.js';
import { isRowId } from '../ids.js';
import { formatTimestamp, parseTimestamp } from '../time.js';
import {
	AntiNukeIncidentLifetime,
	MaximumAntiNukeIncidentEntries,
	type AntiNukeCategory,
	type AntiNukeIncident,
	type AntiNukeIncidentCreateData,
	type AntiNukeIncidentEntry,
	type AntiNukePolicy,
	type AntiNukeResolution
} from './types.js';

type Orm = Database['orm'];
type PolicyRow = Omit<Models.public_GuildAntiNukePolicy, 'guild'>;
type IncidentRow = Omit<Models.public_AntiNukeIncident, 'guild'>;
type Timestamp = IncidentRow['createdAt'];

function toTimestamp(milliseconds: number) {
	return formatTimestamp(milliseconds) as Timestamp;
}

function toSnowflake(value: bigint | null) {
	return value === null ? null : String(value);
}

function toPolicy(row: PolicyRow): AntiNukePolicy {
	return {
		category: row.category,
		enabled: row.enabled,
		threshold: row.threshold,
		window: row.window,
		punishment: row.punishment,
		duration: row.duration
	};
}

function toIncident(row: IncidentRow): AntiNukeIncident {
	return {
		id: String(row.id),
		guildId: String(row.guildId),
		executorId: String(row.executorId),
		category: row.category,
		punishment: row.punishment,
		outcome: row.outcome,
		detail: row.detail,
		entries: Array.isArray(row.entries) ? row.entries : [],
		actionCount: row.actionCount,
		takenRoles: withoutNulls(row.takenRoles).map(String),
		caseId: row.caseId,
		channelId: toSnowflake(row.channelId),
		messageId: toSnowflake(row.messageId),
		resolution: row.resolution,
		resolvedBy: toSnowflake(row.resolvedBy),
		createdAt: parseTimestamp(row.createdAt),
		resolvedAt: row.resolvedAt === null ? null : parseTimestamp(row.resolvedAt)
	};
}

/**
 * Reads the policies a guild set, one per category at most: a category with none uses its default.
 * @param orm The ORM surface to read through.
 * @param guildId The guild's ID.
 */
export async function fetchAntiNukePolicies(orm: Orm, guildId: Snowflake): Promise<AntiNukePolicy[]> {
	const rows = await orm.public.GuildAntiNukePolicy.where({ guildId: BigInt(guildId) }).all();
	return rows.map((row) => toPolicy(row));
}

/**
 * Writes the policy of a category of a guild, in place of the one it had.
 * @param db The database to write through.
 * @param guildId The guild's ID.
 * @param policy The policy.
 * @param language The language a `Guild` row is created with, when the guild has none yet.
 */
export async function writeAntiNukePolicy(db: Database, guildId: Snowflake, policy: AntiNukePolicy, language = 'en-US'): Promise<void> {
	const id = BigInt(guildId);
	const data = {
		enabled: policy.enabled,
		threshold: policy.threshold,
		window: policy.window,
		punishment: policy.punishment,
		duration: policy.punishment === 'Timeout' ? policy.duration : null
	};
	await db.transaction(async (tx) => {
		const updated = await tx.orm.public.GuildAntiNukePolicy.where({ guildId: id, category: policy.category }).updateAndCount(data);
		if (Number(updated) > 0) return;

		await tx.orm.public.Guild.upsert({ create: { id, language }, update: { id } });
		await tx.orm.public.GuildAntiNukePolicy.create({ guildId: id, category: policy.category, ...data });
	});
}

/**
 * Deletes the policy of a category of a guild, which then uses its default.
 * @returns Whether the guild had one.
 */
export async function deleteAntiNukePolicy(db: Database, guildId: Snowflake, category: AntiNukeCategory): Promise<boolean> {
	return Number(await db.orm.public.GuildAntiNukePolicy.where({ guildId: BigInt(guildId), category }).deleteAndCount()) > 0;
}

/**
 * Records an incident, and deletes the ones of the guild older than {@linkcode AntiNukeIncidentLifetime}, so the table
 * needs no task to keep it small.
 * @param db The database to write through.
 * @param guildId The guild's ID.
 * @param data What the incident is recorded with.
 * @param language The language a `Guild` row is created with, when the guild has none yet.
 */
export async function createAntiNukeIncident(
	db: Database,
	guildId: Snowflake,
	data: AntiNukeIncidentCreateData,
	language = 'en-US'
): Promise<AntiNukeIncident> {
	const id = BigInt(guildId);
	const now = Date.now();
	return db.transaction(async (tx) => {
		await tx.orm.public.Guild.upsert({ create: { id, language }, update: { id } });
		await tx.orm.public.AntiNukeIncident.where({ guildId: id })
			.where((row) => row.createdAt.lt(toTimestamp(now - AntiNukeIncidentLifetime)))
			.deleteAndCount();

		const row = await tx.orm.public.AntiNukeIncident.create({
			guildId: id,
			executorId: BigInt(data.executorId),
			category: data.category,
			punishment: data.punishment,
			outcome: data.outcome,
			detail: data.detail,
			entries: data.entries.slice(0, MaximumAntiNukeIncidentEntries) as AntiNukeIncidentEntry[],
			actionCount: Math.max(data.actionCount, data.entries.length),
			takenRoles: data.takenRoles.map(BigInt),
			caseId: data.caseId
		});
		return toIncident(row);
	});
}

/**
 * Reads an incident of a guild by its ID.
 * @param orm The ORM surface to read through.
 * @param guildId The guild's ID, so a button of another guild cannot reach it.
 * @param incidentId The ID of the incident.
 */
export async function fetchAntiNukeIncident(orm: Orm, guildId: Snowflake, incidentId: string): Promise<AntiNukeIncident | null> {
	if (!isRowId(incidentId)) return null;

	const row = await orm.public.AntiNukeIncident.where({ id: BigInt(incidentId), guildId: BigInt(guildId) }).first();
	return row === null ? null : toIncident(row);
}

/**
 * Reads the latest incidents of a guild, the newest first.
 * @param orm The ORM surface to read through.
 * @param guildId The guild's ID.
 * @param limit How many to read at most.
 */
export async function fetchRecentAntiNukeIncidents(orm: Orm, guildId: Snowflake, limit: number): Promise<AntiNukeIncident[]> {
	const rows = await orm.public.AntiNukeIncident.where({ guildId: BigInt(guildId) })
		.orderBy((incident) => incident.id.desc())
		.limit(limit)
		.all();
	return rows.map((row) => toIncident(row));
}

/**
 * How many times an append is tried when another process changed the incident between the read and the write.
 */
const AppendAttempts = 5;

/**
 * Adds an action to an incident that is still open: who crossed a threshold keeps acting while the punishment is on its
 * way. It is listed up to {@linkcode MaximumAntiNukeIncidentEntries}, and counted once.
 *
 * @remarks The actions of a nuke reach several processes at once, so the write only applies to the incident as it was
 * read (its count is the version), and is tried again with what the other process wrote, instead of overwriting it.
 *
 * @param db The database to write through.
 * @param incidentId The ID of the incident.
 * @param entry The action; one already listed is neither listed nor counted again, since the process that opened the
 * incident counted it in its total.
 * @param weight How many actions it stands for.
 * @returns The incident as it is after, `null` when it is gone or kept changing.
 */
export async function appendAntiNukeIncidentEntries(
	db: Database,
	incidentId: string,
	entry: AntiNukeIncidentEntry,
	weight = 1
): Promise<AntiNukeIncident | null> {
	if (!isRowId(incidentId)) return null;

	const id = BigInt(incidentId);
	for (let attempt = 0; attempt < AppendAttempts; ++attempt) {
		const row = await db.orm.public.AntiNukeIncident.first({ id });
		if (row === null) return null;

		const current = Array.isArray(row.entries) ? row.entries : [];
		// The process that opened the incident counted and listed it already:
		if (current.some((listedEntry) => listedEntry.id === entry.id)) return toIncident(row);

		const full = current.length >= MaximumAntiNukeIncidentEntries;
		const [updated] = await db.orm.public.AntiNukeIncident.where({ id, actionCount: row.actionCount }).updateAll({
			entries: full ? current : [...current, entry],
			actionCount: row.actionCount + Math.max(1, Math.trunc(weight))
		});
		if (updated !== undefined) return toIncident(updated);
	}

	return null;
}

/**
 * Sets the message an incident was reported with, so its buttons and its edits find it.
 */
export async function setAntiNukeIncidentMessage(db: Database, incidentId: string, channelId: Snowflake, messageId: Snowflake): Promise<void> {
	if (!isRowId(incidentId)) return;

	await db.orm.public.AntiNukeIncident.where({ id: BigInt(incidentId) }).updateAndCount({
		channelId: BigInt(channelId),
		messageId: BigInt(messageId)
	});
}

/**
 * Closes an incident, only while it is open: two trusted users who click at once close it once.
 * @param db The database to write through.
 * @param incidentId The ID of the incident.
 * @param resolution How it is closed.
 * @param userId Who closed it.
 * @returns Whether it was still open.
 */
export async function resolveAntiNukeIncident(db: Database, incidentId: string, resolution: AntiNukeResolution, userId: Snowflake): Promise<boolean> {
	if (!isRowId(incidentId)) return false;

	const count = await db.orm.public.AntiNukeIncident.where((row) => and(row.id.eq(BigInt(incidentId)), row.resolution.isNull())).updateAndCount({
		resolution,
		resolvedBy: BigInt(userId),
		resolvedAt: toTimestamp(Date.now())
	});
	return Number(count) > 0;
}

/**
 * Opens again an incident that was closed, which is only done when what it was closed with could not be done (Discord
 * refused to give the roles back).
 */
export async function reopenAntiNukeIncident(db: Database, incidentId: string, resolution: AntiNukeResolution): Promise<void> {
	if (!isRowId(incidentId)) return;

	await db.orm.public.AntiNukeIncident.where({ id: BigInt(incidentId), resolution }).updateAndCount({
		resolution: null,
		resolvedBy: null,
		resolvedAt: null
	});
}

/**
 * Records the punishment of an incident that failed and was tried again, only while it is still `Failed`: two processes
 * that try again at once record it once.
 * @param db The database to write through.
 * @param incidentId The ID of the incident.
 * @param data What the new attempt did.
 * @returns The incident as it is after, `null` when it was no longer `Failed`.
 */
export async function retryAntiNukeIncidentOutcome(
	db: Database,
	incidentId: string,
	data: Pick<AntiNukeIncidentCreateData, 'punishment' | 'outcome' | 'detail' | 'takenRoles' | 'caseId'>
): Promise<AntiNukeIncident | null> {
	if (!isRowId(incidentId)) return null;

	const [updated] = await db.orm.public.AntiNukeIncident.where({ id: BigInt(incidentId), outcome: 'Failed' }).updateAll({
		punishment: data.punishment,
		outcome: data.outcome,
		detail: data.detail,
		takenRoles: data.takenRoles.map(BigInt),
		caseId: data.caseId
	});
	return updated === undefined ? null : toIncident(updated);
}
