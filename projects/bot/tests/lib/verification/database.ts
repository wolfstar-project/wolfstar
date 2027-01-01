import type { GuildVerificationConfig } from '#lib/verification/store';
import type {
	LegacyVerificationPass,
	UncopiedVerificationMember,
	VerificationMember,
	VerificationMemberChanges,
	VerificationMemberCreateData,
	VerificationMemberEnd,
	VerificationMemberStage
} from 'wolfstar-database';

/**
 * The rows of the members, in place of the table. A test gives `databaseMock` to its `vi.mock('wolfstar-database')`.
 */
export const table = new Map<string, VerificationMember>();

/**
 * What the guild is set up with, which a test gives to its `vi.mock('#lib/verification/store')` with `storeMock`.
 */
export const state: { config: GuildVerificationConfig } = { config: null as never };

export function addRow(row: VerificationMember): VerificationMember {
	const id = String(table.size + 1);
	const added = { ...row, id };
	table.set(id, added);
	return added;
}

function toColumns(change: VerificationMemberStage | VerificationMemberEnd): Partial<VerificationMember> {
	return 'stage' in change
		? { status: 'Waiting', stageId: change.stage.id, stageName: change.stage.name, stageStartedAt: change.startedAt, expiresAt: change.expiresAt }
		: {
				status: change.status,
				resolution: change.resolution,
				resolvedAt: Date.now(),
				...(change.moderatorId === undefined ? null : { moderatorId: change.moderatorId }),
				...(change.caseId === undefined ? null : { caseId: change.caseId })
			};
}

function rowsOf(guildId: string, userId?: string) {
	return [...table.values()].filter((row) => row.guildId === guildId && (userId === undefined || row.userId === userId));
}

/**
 * The queries of the members with what the database guarantees: a row changes only while its member waits where the
 * caller read them, and a member waits once at most.
 */
export const databaseMock = {
	fetchVerificationMember: vi.fn(async (_orm: unknown, id: string) => table.get(id) ?? null),
	fetchLatestVerificationMember: vi.fn(async (_orm: unknown, guildId: string, userId: string) => rowsOf(guildId, userId).at(-1) ?? null),
	fetchWaitingVerificationMembers: vi.fn(async (_orm: unknown, guildId: string) => rowsOf(guildId).filter((row) => row.status === 'Waiting')),
	fetchGuildIdsWithWaitingVerificationMembers: vi.fn(async () => [
		...new Set([...table.values()].flatMap((row) => (row.status === 'Waiting' ? [row.guildId] : [])))
	]),
	createVerificationMember: vi.fn(async (_db: unknown, data: VerificationMemberCreateData) => {
		for (const row of rowsOf(data.guildId, data.userId)) {
			if (row.status === 'Waiting') {
				table.set(row.id, { ...row, status: 'Left' });
			}
		}
		return addRow({
			id: '',
			guildId: data.guildId,
			userId: data.userId,
			status: 'Waiting',
			resolution: null,
			stageId: null,
			stageName: null,
			attempts: 0,
			stageStartedAt: null,
			expiresAt: null,
			passedStages: data.passedStages ?? [],
			flag: data.flag,
			trust: data.trust ?? null,
			linkedAccounts: data.linkedAccounts ?? 0,
			moderatorId: null,
			caseId: null,
			createdAt: Date.now(),
			resolvedAt: null,
			...toColumns(data.state)
		});
	}),
	updateWaitingVerificationMember: vi.fn(
		async (
			_db: unknown,
			row: Pick<VerificationMember, 'id' | 'stageId' | 'attempts'>,
			{ state: change, ...changes }: VerificationMemberChanges
		) => {
			const stored = table.get(row.id);
			if (stored?.status !== 'Waiting' || stored.stageId !== row.stageId || stored.attempts !== row.attempts) {
				return false;
			}
			table.set(row.id, {
				...stored,
				...(change === undefined ? null : toColumns(change)),
				...(change !== undefined && 'stage' in change ? { attempts: 0 } : null),
				...changes
			});
			return true;
		}
	),
	leaveVerificationMember: vi.fn(async (_db: unknown, guildId: string, userId: string) => {
		const left = rowsOf(guildId, userId).flatMap((row) =>
			row.status === 'Waiting' ? [{ ...row, status: 'Left' as const, resolvedAt: Date.now() }] : []
		);
		for (const row of left) {
			table.set(row.id, row);
		}
		return left;
	}),
	fetchUncopiedVerificationMembers: vi.fn(async () => [] as Array<UncopiedVerificationMember>),
	fetchLegacyVerificationPasses: vi.fn(async () => [] as Array<LegacyVerificationPass>),
	deleteVerificationMember: vi.fn(async (_db: unknown, id: string) => table.delete(id))
};

export const storeMock = {
	readVerificationConfig: vi.fn(async () => state.config),
	fetchGuildVerificationConfig: vi.fn(async () => state.config),
	withVerificationMemberLock: vi.fn(<T>(_guildId: string, _userId: string, callback: () => Promise<T>) => callback())
};
