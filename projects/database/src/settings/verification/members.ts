import type { Snowflake } from 'discord-api-types/v10';
import type { Database, Models } from '../../index.js';
import { isRowId } from '../ids.js';
import { withoutNulls } from '../lists.js';
import { formatTimestamp, parseTimestamp } from '../time.js';
import type {
	VerificationCounts,
	VerificationFlag,
	VerificationMember,
	VerificationResolution,
	VerificationStage,
	VerificationStatus
} from './types.js';

type Orm = Pick<Database['orm'], 'public'>;
type MemberRow = Omit<Models.public_VerificationMember, 'guild' | 'stage' | 'rule'>;
type Timestamp = MemberRow['createdAt'];

function toTimestamp(milliseconds: number) {
	return formatTimestamp(milliseconds) as Timestamp;
}

function toOptionalTimestamp(milliseconds: number | null) {
	return milliseconds === null ? null : toTimestamp(milliseconds);
}

function toMilliseconds(value: string | null) {
	return value === null ? null : parseTimestamp(value);
}

function toText(value: bigint | null) {
	return value === null ? null : String(value);
}

function toRowId(value: string | null) {
	return value !== null && isRowId(value) ? BigInt(value) : null;
}

function toMember(row: MemberRow): VerificationMember {
	return {
		id: String(row.id),
		guildId: String(row.guildId),
		userId: String(row.userId),
		status: row.status,
		resolution: row.resolution,
		stageId: toText(row.stageId),
		stageName: row.stageName,
		attempts: row.attempts,
		stageStartedAt: toMilliseconds(row.stageStartedAt),
		expiresAt: toMilliseconds(row.expiresAt),
		passedStages: withoutNulls(row.passedStages).map(String),
		flag: row.flagged
			? {
					ruleId: toText(row.ruleId),
					ruleName: row.ruleName ?? '',
					accountCreatedAt: toMilliseconds(row.accountCreatedAt) ?? parseTimestamp(row.createdAt),
					defaultAvatar: row.defaultAvatar,
					generatedName: row.generatedName
				}
			: null,
		trust: row.trust,
		linkedAccounts: row.linkedAccounts,
		moderatorId: toText(row.moderatorId),
		caseId: row.caseId,
		createdAt: parseTimestamp(row.createdAt),
		resolvedAt: toMilliseconds(row.resolvedAt)
	};
}

/**
 * The stage a row of a member is on.
 */
export interface VerificationMemberStage {
	readonly stage: Pick<VerificationStage, 'id' | 'name'>;
	/** In milliseconds, `null` for a stage that does not start yet. */
	readonly startedAt: number | null;
	readonly expiresAt: number | null;
}

/**
 * What became of a member.
 */
export interface VerificationMemberEnd {
	readonly status: Exclude<VerificationStatus, 'Waiting'>;
	readonly resolution: VerificationResolution | null;
	readonly moderatorId?: Snowflake | null;
	readonly caseId?: number | null;
}

/**
 * What the row of a member is made with.
 */
export interface VerificationMemberCreateData {
	readonly guildId: Snowflake;
	readonly userId: Snowflake;
	readonly flag: VerificationFlag | null;
	/** Where the member waits, or what became of them at once (a rule removed them, a moderator let them in). */
	readonly state: VerificationMemberStage | VerificationMemberEnd;
	readonly passedStages?: ReadonlyArray<string>;
	readonly trust?: number | null;
	readonly linkedAccounts?: number;
}

/**
 * Makes the row of a member. A row of theirs that still waits is of an earlier stay in the guild, which the bot did not
 * see end, or of before a rule flagged them: it is marked as left first, so a member waits once at most.
 *
 * @param db The database to write through.
 * @param data What the row is made with.
 * @param language The language a `Guild` row is created with, when the guild has none yet.
 */
export async function createVerificationMember(db: Database, data: VerificationMemberCreateData, language = 'en-US'): Promise<VerificationMember> {
	const ruleId = toRowId(data.flag?.ruleId ?? null);
	try {
		return await insertMember(db, data, ruleId, language);
	} catch (error) {
		// The dashboard deleted the rule since the bot read it: the row keeps its name, as when it is deleted later.
		if (ruleId !== null && isErrorOf(error, RuleForeignKey)) {
			return insertMember(db, data, null, language);
		}
		throw error;
	}
}

/**
 * The name of the foreign key of a row to the rule that stopped or flagged the member.
 */
const RuleForeignKey = 'VerificationMember_rule_id_fkey';

function isErrorOf(error: unknown, constraint: string) {
	for (let current = error; current instanceof Error; current = current.cause) {
		if (current.message.includes(constraint) || (current as { constraint?: unknown }).constraint === constraint) {
			return true;
		}
	}
	return false;
}

function insertMember(db: Database, data: VerificationMemberCreateData, ruleId: bigint | null, language: string) {
	const guildId = BigInt(data.guildId);
	const userId = BigInt(data.userId);
	const now = toTimestamp(Date.now());
	const { flag, state } = data;
	return db.transaction(async (tx) => {
		await tx.orm.public.Guild.upsert({ create: { id: guildId, language }, update: { id: guildId } });
		await tx.orm.public.VerificationMember.where({ guildId, userId, status: 'Waiting' }).updateAndCount({ status: 'Left', resolvedAt: now });

		const row = await tx.orm.public.VerificationMember.create({
			guildId,
			userId,
			...('stage' in state
				? { status: 'Waiting' as const, ...toStageColumns(state) }
				: {
						status: state.status,
						resolution: state.resolution,
						moderatorId: toRowId(state.moderatorId ?? null),
						caseId: state.caseId ?? null,
						resolvedAt: now
					}),
			passedStages: (data.passedStages ?? []).map(BigInt),
			flagged: flag !== null,
			ruleId,
			ruleName: flag?.ruleName ?? null,
			accountCreatedAt: toOptionalTimestamp(flag?.accountCreatedAt ?? null),
			defaultAvatar: flag?.defaultAvatar ?? false,
			generatedName: flag?.generatedName ?? false,
			trust: data.trust ?? null,
			linkedAccounts: data.linkedAccounts ?? 0,
			createdAt: now
		});
		return toMember(row);
	});
}

function toStageColumns({ stage, startedAt, expiresAt }: VerificationMemberStage) {
	return {
		stageId: BigInt(stage.id),
		stageName: stage.name,
		stageStartedAt: toOptionalTimestamp(startedAt),
		expiresAt: toOptionalTimestamp(expiresAt)
	};
}

/**
 * Reads a row by its ID, whatever its guild: the job of a time limit only knows that.
 */
export async function fetchVerificationMember(orm: Orm, rowId: string): Promise<VerificationMember | null> {
	if (!isRowId(rowId)) {
		return null;
	}

	const row = await orm.public.VerificationMember.first({ id: BigInt(rowId) });
	return row === null ? null : toMember(row);
}

/**
 * Reads the latest row of a member of a guild, which is the one they wait on when they wait.
 */
export async function fetchLatestVerificationMember(orm: Orm, guildId: Snowflake, userId: Snowflake): Promise<VerificationMember | null> {
	const row = await orm.public.VerificationMember.where({ guildId: BigInt(guildId), userId: BigInt(userId) })
		.orderBy((member) => member.id.desc())
		.first();
	return row === null ? null : toMember(row);
}

/**
 * Reads the members of a guild who wait now, oldest first: their time limits follow the stages when those are written.
 */
export async function fetchWaitingVerificationMembers(orm: Orm, guildId: Snowflake): Promise<Array<VerificationMember>> {
	const rows = await orm.public.VerificationMember.where({ guildId: BigInt(guildId), status: 'Waiting' })
		.orderBy((member) => member.id.asc())
		.all();
	return rows.map((row) => toMember(row));
}

/**
 * Reads the guilds that have members who wait now.
 */
export async function fetchGuildIdsWithWaitingVerificationMembers(orm: Orm): Promise<Array<Snowflake>> {
	const rows = await orm.public.VerificationMember.where({ status: 'Waiting' }).select('guildId').distinct('guildId').all();
	return rows.map((row) => String(row.guildId));
}

/**
 * What changes of the row of a member who waits.
 */
export interface VerificationMemberChanges {
	/** Where they go on waiting, with no wrong answer yet, or what became of them. */
	readonly state?: VerificationMemberStage | VerificationMemberEnd;
	/** The wrong answers they gave to the stage they stay on. */
	readonly attempts?: number;
	/** The deadline of the stage they stay on, in milliseconds. */
	readonly expiresAt?: number | null;
	readonly passedStages?: ReadonlyArray<string>;
	readonly trust?: number;
	readonly linkedAccounts?: number;
}

/**
 * Changes the row of a member, only while they wait where the caller read them: on the same stage, with the same wrong
 * answers. A click, the page, the time limit and a moderator that act on the same member at once do it once.
 *
 * @param db The database to write through.
 * @param row The row, as the caller read it.
 * @param changes What changes.
 * @returns Whether the member was still there.
 */
export async function updateWaitingVerificationMember(
	db: Database,
	row: Pick<VerificationMember, 'id' | 'stageId' | 'attempts'>,
	changes: VerificationMemberChanges
): Promise<boolean> {
	if (!isRowId(row.id)) {
		return false;
	}

	const { state } = changes;
	const count = await db.orm.public.VerificationMember.where({
		id: BigInt(row.id),
		status: 'Waiting',
		stageId: toRowId(row.stageId),
		attempts: row.attempts
	}).updateAndCount({
		...(state === undefined ? null : 'stage' in state ? { ...toStageColumns(state), attempts: 0 } : toEndColumns(state)),
		...(changes.attempts === undefined ? null : { attempts: changes.attempts }),
		...(changes.expiresAt === undefined ? null : { expiresAt: toOptionalTimestamp(changes.expiresAt) }),
		...(changes.passedStages === undefined ? null : { passedStages: changes.passedStages.map(BigInt) }),
		...(changes.trust === undefined ? null : { trust: changes.trust }),
		...(changes.linkedAccounts === undefined ? null : { linkedAccounts: changes.linkedAccounts })
	});
	return Number(count) > 0;
}

function toEndColumns(state: VerificationMemberEnd) {
	return {
		status: state.status,
		resolution: state.resolution,
		resolvedAt: toTimestamp(Date.now()),
		...(state.moderatorId === undefined ? null : { moderatorId: toRowId(state.moderatorId) }),
		...(state.caseId === undefined ? null : { caseId: state.caseId })
	};
}

/**
 * Marks as left the row of a member who waited in a guild and left it.
 * @returns The rows that waited.
 */
export async function leaveVerificationMember(db: Database, guildId: Snowflake, userId: Snowflake): Promise<Array<VerificationMember>> {
	const rows = await db.orm.public.VerificationMember.where({
		guildId: BigInt(guildId),
		userId: BigInt(userId),
		status: 'Waiting'
	}).updateAll({ status: 'Left', resolvedAt: toTimestamp(Date.now()) });
	return rows.map((row) => toMember(row));
}

/**
 * Deletes a row, which is only done to the one of a member who could not be held whole (the time limit could not be
 * scheduled): they do not wait after all.
 * @returns Whether the row existed.
 */
export async function deleteVerificationMember(db: Database, rowId: string): Promise<boolean> {
	if (!isRowId(rowId)) {
		return false;
	}

	return Number(await db.orm.public.VerificationMember.where({ id: BigInt(rowId) }).deleteAndCount()) > 0;
}

/**
 * Counts what the verification of a guild did since a time: who a rule stopped or flagged, by when they joined, who was
 * verified or failed, by when they were, and who waits now.
 * @param since The time to count from, in milliseconds.
 */
export async function countVerificationMembers(orm: Orm, guildId: Snowflake, since: number): Promise<VerificationCounts> {
	const id = BigInt(guildId);
	const from = toTimestamp(since);
	const members = orm.public.VerificationMember;
	const resolved = (criteria: { status?: 'Verified'; resolution?: 'TimeLimit' | 'Attempts' }) =>
		members
			.where({ guildId: id, ...criteria })
			.where((row) => row.resolvedAt.gte(from))
			.aggregate((aggregate) => ({ total: aggregate.count() }));

	const [stopped, verified, late, wrong, waiting] = await Promise.all([
		members
			.where({ guildId: id, flagged: true })
			.where((row) => row.createdAt.gte(from))
			.aggregate((aggregate) => ({ total: aggregate.count() })),
		resolved({ status: 'Verified' }),
		// A member who failed a stage was kicked, or stayed as the stage says; either way the stage decided it:
		resolved({ resolution: 'TimeLimit' }),
		resolved({ resolution: 'Attempts' }),
		members.where({ guildId: id, status: 'Waiting' }).aggregate((aggregate) => ({ total: aggregate.count() }))
	]);
	return { stopped: stopped.total, verified: verified.total, failed: late.total + wrong.total, waiting: waiting.total };
}
