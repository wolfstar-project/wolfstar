import { and } from '@prisma/orm-postgres/orm-client';
import type { Snowflake } from 'discord-api-types/v10';
import type { Database, Models } from '../../index.js';
import { isRowId } from '../ids.js';
import { formatTimestamp, parseTimestamp } from '../time.js';

type Orm = Pick<Database['orm'], 'public'>;
type Timestamp = Models.public_VerificationRequest['createdAt'];

/**
 * What the website asks the bot to do, as the `VerificationRequestKind` enum stores it:
 * - `Trust`: the page measured a member on a `Trust` stage, and they pass it.
 * - `Captcha`: a member passed the captcha of a `Captcha` stage.
 * - `Verify` and `Kick`: a moderator lets a member in, or kicks them, from the queue.
 * - `PostMessage`: posts the verification message, or edits it.
 */
export type VerificationRequestKind = Models.public_VerificationRequest['kind'];

/**
 * A request of the website, as it is stored: what is in it is not trusted, see the bot's `parseVerificationRequest`.
 */
export interface VerificationRequestRecord {
	readonly id: string;
	readonly guildId: Snowflake;
	readonly kind: VerificationRequestKind;
	readonly userId: Snowflake | null;
	/** The row of the member the website read, and the stage it was on. */
	readonly memberRowId: string | null;
	readonly stageId: string | null;
	/** Where `PostMessage` posts, `null` for the channel the message is in. */
	readonly channelId: Snowflake | null;
	readonly moderatorId: Snowflake | null;
	readonly trust: number | null;
	readonly linkedAccounts: number | null;
	readonly reason: string | null;
	/** In milliseconds. */
	readonly createdAt: number;
}

function toText(value: bigint | null) {
	return value === null ? null : String(value);
}

/**
 * Reads a request of the website that is not done yet.
 * @returns The request, `null` when it was done already or does not exist.
 */
export async function fetchUnprocessedVerificationRequest(orm: Orm, requestId: string): Promise<VerificationRequestRecord | null> {
	if (!isRowId(requestId)) {
		return null;
	}

	const row = await orm.public.VerificationRequest.where((request) => and(request.id.eq(BigInt(requestId)), request.processedAt.isNull())).first();
	if (row === null) {
		return null;
	}

	return {
		id: String(row.id),
		guildId: String(row.guildId),
		kind: row.kind,
		userId: toText(row.userId),
		memberRowId: toText(row.memberRowId),
		stageId: toText(row.stageId),
		channelId: toText(row.channelId),
		moderatorId: toText(row.moderatorId),
		trust: row.trust,
		linkedAccounts: row.linkedAccounts,
		reason: row.reason,
		createdAt: parseTimestamp(row.createdAt)
	};
}

/**
 * Marks a request of the website as done, with why it could not be, once: `processed_at` is only set when the request
 * was handled, so one a process took and could not finish (it stopped) is found again by the sweep.
 * @param error Why it could not be done, `null` when it was.
 * @returns Whether the request was not done yet.
 */
export async function completeVerificationRequest(db: Database, requestId: string, error: string | null): Promise<boolean> {
	if (!isRowId(requestId)) {
		return false;
	}

	// One `UPDATE … WHERE processed_at IS NULL RETURNING`: `update()` reads the row first and would let two complete it.
	const rows = await db.orm.public.VerificationRequest.where((request) =>
		and(request.id.eq(BigInt(requestId)), request.processedAt.isNull())
	).updateAll({
		processedAt: formatTimestamp(Date.now()) as Timestamp,
		error
	});
	return rows.length > 0;
}

/**
 * Reads the IDs of the requests nobody claimed that were made before a time, the oldest first.
 * @param before The time, in milliseconds: a newer request is left to its notification.
 * @param limit How many to read at most.
 */
export async function fetchPendingVerificationRequestIds(orm: Orm, before: number, limit: number): Promise<Array<string>> {
	const rows = await orm.public.VerificationRequest.where((request) =>
		and(request.processedAt.isNull(), request.createdAt.lt(formatTimestamp(before) as Timestamp))
	)
		.select('id')
		.orderBy((request) => request.id.asc())
		.limit(limit)
		.all();
	return rows.map((row) => String(row.id));
}
