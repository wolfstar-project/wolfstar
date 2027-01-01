import type { Database } from '../../../src/index.js';
import {
	createVerificationStage,
	fetchVerificationConfig,
	setVerificationMessage,
	writeVerification
} from '../../../src/settings/verification/stages.js';
import type { VerificationStageInput } from '../../../src/settings/verification/types.js';

const Guild = '254360814063058944';

const stage: VerificationStageInput = {
	name: 'Rules',
	enabled: true,
	audience: 'Everyone',
	trigger: 'Join',
	challenge: 'Button',
	question: null,
	answers: [],
	maxAttempts: 3,
	timeLimit: 600,
	roleId: null,
	failureAction: 'None',
	failureTimeout: null
};

interface StoredStage {
	id: bigint;
	createdAt: string;
}

interface State {
	verification: { id: bigint; revision: number; messageId: bigint | null } | null;
	stages: Array<StoredStage>;
	reads: Array<string>;
}

/**
 * A database that keeps the row of the verification and its stages in memory, and undoes a transaction that throws as
 * PostgreSQL would.
 */
function createDatabase(state: State): Database {
	const orm = {
		public: {
			Guild: { upsert: async () => undefined },
			Modules: { upsert: async () => undefined },
			GuildVerification: {
				upsert: async ({ create }: { create: { id: bigint } }) => {
					state.verification ??= { id: create.id, revision: 0, messageId: null };
				},
				first: async () => {
					state.reads.push('message');
					return state.verification === null ? null : { channelId: null, ...state.verification };
				},
				where: (criteria: { revision?: number }) => ({
					updateAndCount: async (data: Partial<NonNullable<State['verification']>>) => {
						if (state.verification === null) {
							return 0;
						}
						if (criteria.revision !== undefined && criteria.revision !== state.verification.revision) {
							return 0;
						}
						Object.assign(state.verification, data);
						return 1;
					}
				})
			},
			GuildVerificationStage: {
				where: () => ({
					orderBy: () => ({
						all: async () => {
							state.reads.push('stages');
							return state.stages;
						}
					})
				}),
				create: async (data: Partial<StoredStage>) => {
					const row = { id: BigInt(state.stages.length + 1), createdAt: '2026-11-26 21:00:00.000', ...data };
					state.stages.push(row);
					return row;
				}
			}
		}
	};

	const db = {
		orm,
		transaction: async <T>(run: (tx: { orm: typeof orm }) => Promise<T>) => {
			const snapshot = structuredClone({ verification: state.verification, stages: state.stages });
			try {
				return await run({ orm });
			} catch (error) {
				state.verification = snapshot.verification;
				state.stages = snapshot.stages;
				throw error;
			}
		}
	};
	return db as never;
}

function createState(revision: number | null): State {
	return { verification: revision === null ? null : { id: BigInt(Guild), revision, messageId: null }, stages: [], reads: [] };
}

describe('writeVerification', () => {
	test('GIVEN the revision the editor read THEN the write goes through and the revision grows by one', async () => {
		const state = createState(4);
		const result = await writeVerification(createDatabase(state), Guild, 4, setVerificationMessage('1', '2'));
		expect(result).toEqual({ ok: true, value: undefined, revision: 5 });
		expect(state.verification).toMatchObject({ revision: 5, messageId: 2n });
	});

	test('GIVEN a stale revision THEN the write is refused and nothing is written', async () => {
		const state = createState(5);
		const result = await writeVerification(createDatabase(state), Guild, 4, createVerificationStage(stage, false));
		expect(result).toEqual({ ok: false, error: { code: 'Conflict' } });
		expect(state.stages).toEqual([]);
		expect(state.verification?.revision).toBe(5);
	});

	test('GIVEN a guild with no row THEN the row is created at revision 0 and the first editor passes', async () => {
		const state = createState(null);
		const result = await writeVerification(createDatabase(state), Guild, 0, createVerificationStage(stage, false));
		expect(result).toMatchObject({ ok: true, revision: 1, value: { name: 'Rules', position: 0 } });
		expect(state.verification?.revision).toBe(1);
	});

	test('GIVEN two editors that read the same revision THEN only the first one writes', async () => {
		const state = createState(2);
		const db = createDatabase(state);
		const first = await writeVerification(db, Guild, 2, createVerificationStage(stage, false));
		const second = await writeVerification(db, Guild, 2, createVerificationStage({ ...stage, name: 'Other' }, false));
		expect(first.ok).toBe(true);
		expect(second).toEqual({ ok: false, error: { code: 'Conflict' } });
		expect(state.stages).toHaveLength(1);
	});

	test('GIVEN an invalid stage THEN it is refused and the revision is undone', async () => {
		const state = createState(1);
		const result = await writeVerification(createDatabase(state), Guild, 1, createVerificationStage({ ...stage, name: '' }, false));
		expect(result).toEqual({ ok: false, error: { code: 'Invalid', problems: ['NameLength'] } });
		expect(state.verification?.revision).toBe(1);
	});
});

describe('fetchVerificationConfig', () => {
	test('GIVEN a guild THEN its revision is read before its stages', async () => {
		const state = createState(3);
		const config = await fetchVerificationConfig(createDatabase(state).orm, Guild);
		expect(state.reads).toEqual(['message', 'stages']);
		expect(config.message.revision).toBe(3);
	});

	test('GIVEN a guild with no row THEN it reads at revision 0', async () => {
		const config = await fetchVerificationConfig(createDatabase(createState(null)).orm, Guild);
		expect(config.message).toEqual({ channelId: null, messageId: null, revision: 0 });
	});
});
