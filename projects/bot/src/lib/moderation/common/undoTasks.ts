import { UndoTaskJobOptions } from '#lib/moderation/common/constants';
import { getUndoTaskId, getUndoTaskName } from '#lib/moderation/common/util';
import { fromModerationRow } from '#lib/moderation/managers/ModerationRecord';
import { TypeMetadata } from '#utils/moderationConstants';
import type { TypeVariation } from '#utils/moderationConstants';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import { fetchModerationCasesData } from 'wolfstar-database';

/**
 * What the job that undoes a case when it expires needs of it.
 */
export interface UndoTaskData {
	type: TypeVariation;
	id: number;
	userId: Snowflake;
	guildId: Snowflake;
	duration: number;
	extraData: unknown;
	/** When the case expires, in milliseconds. */
	expiresAt: number;
}

/**
 * Whether a temporary case still has to be undone.
 *
 * @param metadata - The metadata of the case.
 */
export function isCaseInCourse(metadata: TypeMetadata) {
	const ended = TypeMetadata.Undo | TypeMetadata.Archived | TypeMetadata.Completed;
	return (metadata & TypeMetadata.Temporary) === TypeMetadata.Temporary && (metadata & ended) === 0;
}

/**
 * Schedules the job that undoes a case when it expires, at once when it did, which does nothing for a type that has
 * nothing to undo.
 *
 * @param data - The case.
 */
export async function scheduleUndoTask(data: UndoTaskData) {
	const name = getUndoTaskName(data.type);
	if (name === null) return;

	await container.tasks.create(
		{
			name,
			payload: { caseID: data.id, userID: data.userId, guildID: data.guildId, duration: data.duration, extraData: data.extraData as never }
		},
		{
			repeated: false,
			delay: Math.max(0, data.expiresAt - Date.now()),
			customJobOptions: { jobId: getUndoTaskId(data.guildId, data.id), ...UndoTaskJobOptions }
		}
	);
}

/**
 * Schedules the jobs that undo the temporary cases of a guild that are in course, as the database has them. Running it
 * again changes nothing: a job has the ID of its case.
 *
 * @param guildId - The guild.
 */
export async function scheduleGuildUndoTasks(guildId: Snowflake): Promise<void> {
	const { orm } = container.prisma;
	const rows = await orm.public.ModerationAction.where({ guildId: BigInt(guildId) }).all();
	const cases = rows.map(fromModerationRow).filter((entry) => isCaseInCourse(entry.metadata));
	if (cases.length === 0) return;

	const data = await fetchModerationCasesData(orm, guildId);
	for (const { duration, ...entry } of cases) {
		if (duration === null) continue;
		await scheduleUndoTask({
			type: entry.type,
			id: entry.id,
			userId: entry.userId,
			guildId,
			duration,
			extraData: data.get(entry.id)?.extraData ?? null,
			expiresAt: entry.createdAt + duration
		});
	}
}
