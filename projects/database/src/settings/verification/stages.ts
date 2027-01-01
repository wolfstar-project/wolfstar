import type { Snowflake } from 'discord-api-types/v10';
import { withoutNulls } from '../lists.js';
import type { Database, Models } from '../../index.js';
import type { DatabaseTransaction } from '../storage.js';
import { parseTimestamp } from '../time.js';
import type { VerificationConfig, VerificationMessage, VerificationStage, VerificationStageInput } from './types.js';
import { moveVerificationStage, sortVerificationStages, validateVerificationStage } from './validation.js';
import type { VerificationStageProblem } from './validation.js';

type Orm = Pick<Database['orm'], 'public'>;
type MessageRow = Omit<Models.public_GuildVerification, 'modules'>;
type StageRow = Omit<Models.public_GuildVerificationStage, 'guild'>;

function toSnowflake(value: bigint | null) {
	return value === null ? null : String(value);
}

function toBigInt(value: Snowflake | null) {
	return value === null ? null : BigInt(value);
}

function toMessage(row: MessageRow | null): VerificationMessage {
	return {
		channelId: row === null ? null : toSnowflake(row.channelId),
		messageId: row === null ? null : toSnowflake(row.messageId),
		revision: row?.revision ?? 0
	};
}

function toStage(row: StageRow): VerificationStage {
	return {
		id: String(row.id),
		guildId: String(row.guildId),
		position: row.position,
		name: row.name,
		enabled: row.enabled,
		audience: row.audience,
		trigger: row.trigger,
		challenge: row.challenge,
		question: row.question,
		answers: withoutNulls(row.answers),
		maxAttempts: row.maxAttempts,
		timeLimit: row.timeLimit,
		roleId: toSnowflake(row.roleId),
		failureAction: row.failureAction,
		failureTimeout: row.failureTimeout,
		createdAt: parseTimestamp(row.createdAt)
	};
}

function toStageColumns(input: VerificationStageInput) {
	return {
		name: input.name,
		enabled: input.enabled,
		audience: input.audience,
		trigger: input.trigger,
		challenge: input.challenge,
		question: input.question,
		answers: [...input.answers],
		maxAttempts: input.maxAttempts,
		timeLimit: input.timeLimit,
		roleId: toBigInt(input.roleId),
		failureAction: input.failureAction,
		failureTimeout: input.failureTimeout
	};
}

/**
 * Reads where the verification message of a guild is, and the revision.
 * @returns The message, none at revision `0` when the guild has no row.
 */
export async function fetchVerificationMessage(orm: Orm, guildId: Snowflake): Promise<VerificationMessage> {
	return toMessage(await orm.public.GuildVerification.first({ id: BigInt(guildId) }));
}

/**
 * Reads the stages of a guild, in the order they run.
 */
export async function fetchVerificationStages(orm: Orm, guildId: Snowflake): Promise<Array<VerificationStage>> {
	const rows = await orm.public.GuildVerificationStage.where({ guildId: BigInt(guildId) })
		.orderBy([(stage) => stage.position.asc(), (stage) => stage.id.asc()])
		.all();
	return sortVerificationStages(rows.map((row) => toStage(row)));
}

/**
 * Reads a guild's verification for an editor.
 *
 * @remarks The revision is read before the stages, one after the other: a write that lands in between makes the
 * editor's revision stale, so its next write is refused. Read in the other order, stale stages would go with a newer
 * revision and a write would overwrite what the editor never saw.
 */
export async function fetchVerificationConfig(orm: Orm, guildId: Snowflake): Promise<VerificationConfig> {
	const message = await fetchVerificationMessage(orm, guildId);
	const stages = await fetchVerificationStages(orm, guildId);
	return { message, stages };
}

/**
 * Why a write of the verification was refused:
 * - `Conflict`: someone wrote first since the editor read the revision; nothing was written.
 * - `Invalid`: the stage breaks a rule of `validateVerificationStage`.
 * - `UnknownStage`: the stage is not one of the guild anymore.
 */
export type VerificationWriteError =
	| { readonly code: 'Conflict' }
	| { readonly code: 'Invalid'; readonly problems: ReadonlyArray<VerificationStageProblem> }
	| { readonly code: 'UnknownStage' };

export type VerificationWriteResult<Value> =
	| { readonly ok: true; readonly value: Value; readonly revision: number }
	| { readonly ok: false; readonly error: VerificationWriteError };

/**
 * What a write does once the revision is taken, in its transaction: it reads the stages of the guild as they are then.
 * It refuses with {@linkcode refuseVerificationWrite}, which undoes the transaction.
 */
export type VerificationWrite<Value> = (tx: DatabaseTransaction, stages: ReadonlyArray<VerificationStage>, guildId: bigint) => Promise<Value>;

class VerificationWriteRefusal extends Error {
	public constructor(public readonly refusal: Exclude<VerificationWriteError, { code: 'Conflict' }>) {
		super(`The write of the verification was refused: ${refusal.code}`);
	}
}

/**
 * Refuses a write from inside it: the transaction is undone, the revision with it.
 */
export function refuseVerificationWrite(refusal: Exclude<VerificationWriteError, { code: 'Conflict' }>): never {
	throw new VerificationWriteRefusal(refusal);
}

/**
 * Writes a guild's verification, only when nobody wrote it since the editor read `revision`.
 *
 * @remarks The guard runs first, in the transaction of the write: `UPDATE "GuildVerification" SET revision = revision + 1
 * WHERE id = $guild AND revision = $read`. A row changed by no one means someone else wrote first. The row is created
 * at revision `0` when the guild has none, so the first editor reads `0` and passes. The website writes the same way.
 *
 * @param db The database to write through.
 * @param guildId The guild's ID.
 * @param revision The revision the editor read when it opened.
 * @param write What it writes.
 * @param language The language a `Guild` row is created with, when the guild has none yet.
 * @returns What the write returned with the new revision, or why it was refused.
 */
export async function writeVerification<Value>(
	db: Database,
	guildId: Snowflake,
	revision: number,
	write: VerificationWrite<Value>,
	language = 'en-US'
): Promise<VerificationWriteResult<Value>> {
	const id = BigInt(guildId);
	try {
		return await db.transaction(async (tx): Promise<VerificationWriteResult<Value>> => {
			await tx.orm.public.Guild.upsert({ create: { id, language }, update: { id } });
			await tx.orm.public.Modules.upsert({ create: { id }, update: { id } });
			await tx.orm.public.GuildVerification.upsert({ create: { id }, update: { id } });

			const taken = await tx.orm.public.GuildVerification.where({ id, revision }).updateAndCount({ revision: revision + 1 });
			if (taken === 0) {
				return { ok: false, error: { code: 'Conflict' } };
			}

			const stages = await fetchVerificationStages(tx.orm, guildId);
			const value = await write(tx, stages, id);
			return { ok: true, value, revision: revision + 1 };
		});
	} catch (error) {
		if (error instanceof VerificationWriteRefusal) {
			return { ok: false, error: error.refusal };
		}
		throw error;
	}
}

/**
 * Creates a stage at the end of the order.
 * @param input The stage, normalized.
 * @param captchaAvailable Whether the website serves the `Captcha` challenge yet.
 */
export function createVerificationStage(input: VerificationStageInput, captchaAvailable: boolean): VerificationWrite<VerificationStage> {
	return async (tx, stages, guildId) => {
		const problems = validateVerificationStage(input, { others: stages, creating: true, previousChallenge: null, captchaAvailable });
		if (problems.length > 0) {
			refuseVerificationWrite({ code: 'Invalid', problems });
		}

		const row = await tx.orm.public.GuildVerificationStage.create({ guildId, position: stages.length, ...toStageColumns(input) });
		return toStage(row);
	};
}

/**
 * Replaces what a stage is set to.
 * @param stageId The stage.
 * @param input The stage, normalized.
 * @param captchaAvailable Whether the website serves the `Captcha` challenge yet: a stage that has it keeps it anyway.
 */
export function updateVerificationStage(
	stageId: string,
	input: VerificationStageInput,
	captchaAvailable: boolean
): VerificationWrite<VerificationStage> {
	return async (tx, stages, guildId) => {
		const stage = findStage(stages, stageId);
		const others = stages.filter((entry) => entry.id !== stage.id);
		const problems = validateVerificationStage(input, { others, creating: false, previousChallenge: stage.challenge, captchaAvailable });
		if (problems.length > 0) {
			refuseVerificationWrite({ code: 'Invalid', problems });
		}

		await tx.orm.public.GuildVerificationStage.where({ id: BigInt(stage.id), guildId }).updateAndCount(toStageColumns(input));
		return { ...stage, ...input };
	};
}

/**
 * Switches a stage on or off. Nothing else is checked, so a stage that broke a rule since can still be switched off.
 */
export function setVerificationStageEnabled(stageId: string, enabled: boolean): VerificationWrite<VerificationStage> {
	return async (tx, stages, guildId) => {
		const stage = findStage(stages, stageId);
		await tx.orm.public.GuildVerificationStage.where({ id: BigInt(stage.id), guildId }).updateAndCount({ enabled });
		return { ...stage, enabled };
	};
}

/**
 * Deletes a stage and numbers the others again. The rows of the members keep its name.
 */
export function deleteVerificationStage(stageId: string): VerificationWrite<VerificationStage> {
	return async (tx, stages, guildId) => {
		const stage = findStage(stages, stageId);
		await tx.orm.public.GuildVerificationStage.where({ id: BigInt(stage.id), guildId }).deleteAndCount();
		await writePositions(
			tx,
			guildId,
			stages.filter((entry) => entry.id !== stage.id).map((entry) => entry.id)
		);
		return stage;
	};
}

/**
 * Moves a stage up (a negative offset) or down the order, and numbers every stage again.
 */
export function moveVerificationStageBy(stageId: string, offset: number): VerificationWrite<ReadonlyArray<string>> {
	return async (tx, stages, guildId) => {
		const order = moveVerificationStage(stages, stageId, offset);
		if (order === null) {
			refuseVerificationWrite({ code: 'UnknownStage' });
		}

		await writePositions(tx, guildId, order);
		return order;
	};
}

/**
 * Remembers where the bot posted the verification message, which only the bot writes.
 */
export function setVerificationMessage(channelId: Snowflake | null, messageId: Snowflake | null): VerificationWrite<void> {
	return async (tx, _stages, guildId) => {
		await tx.orm.public.GuildVerification.where({ id: guildId }).updateAndCount({
			channelId: toBigInt(channelId),
			messageId: toBigInt(messageId)
		});
	};
}

function findStage(stages: ReadonlyArray<VerificationStage>, stageId: string): VerificationStage {
	const stage = stages.find((entry) => entry.id === stageId);
	return stage ?? refuseVerificationWrite({ code: 'UnknownStage' });
}

async function writePositions(tx: DatabaseTransaction, guildId: bigint, order: ReadonlyArray<string>) {
	for (const [position, id] of order.entries()) {
		await tx.orm.public.GuildVerificationStage.where({ id: BigInt(id), guildId }).updateAndCount({ position });
	}
}
