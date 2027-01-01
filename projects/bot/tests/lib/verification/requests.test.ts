import { kickVerificationMember, letInVerificationMember } from '#lib/verification/admit';
import { failVerificationStageLocked, fetchVerificationGuildMember, passVerificationStageLocked } from '#lib/verification/members';
import { postVerificationMessage } from '#lib/verification/message';
import { handleVerificationRequest, parseVerificationRequest } from '#lib/verification/requests';
import { container } from '@wolfstar/http-framework';
import type { VerificationMember, VerificationRequestRecord, VerificationStage } from 'wolfstar-database';
import { addRow, state, table } from './database';
import { createConfig, createRow, createStage, guild, guildId, minute, moderatorId, userId } from './fixtures';

// The requests, in place of the table: one is done when it has an entry in `processed`, which is only set once it was handled.
const { requests, processed } = vi.hoisted(() => ({
	requests: new Map<string, VerificationRequestRecord>(),
	processed: new Map<string, string | null>()
}));

vi.mock('wolfstar-database', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import('./database')).databaseMock,
	fetchUnprocessedVerificationRequest: vi.fn(async (_orm: unknown, id: string) => (processed.has(id) ? null : (requests.get(id) ?? null))),
	completeVerificationRequest: vi.fn(async (_db: unknown, id: string, error: string | null) => {
		if (processed.has(id)) {
			return false;
		}
		processed.set(id, error);
		return true;
	})
}));
vi.mock('#lib/verification/store', async () => (await import('./database')).storeMock);
vi.mock('#lib/verification/admit', () => ({
	letInVerificationMember: vi.fn(async () => ({ ok: true, value: { changed: true } })),
	kickVerificationMember: vi.fn(async () => ({ ok: true, value: { caseId: 1 } }))
}));
vi.mock('#lib/verification/message', () => ({ postVerificationMessage: vi.fn(async () => ({ ok: true, value: {} })) }));
vi.mock('#lib/verification/members', () => ({
	failVerificationStageLocked: vi.fn(async () => 'Failed'),
	fetchVerificationGuildMember: vi.fn(),
	hasCompletedNativeOnboarding: vi.fn(() => false),
	passVerificationStageLocked: vi.fn(async () => ({ kind: 'Passed', next: { kind: 'Done' } }))
}));

const member = { guildId, id: userId, joinedTimestamp: null as number | null };

function record(overrides: Partial<VerificationRequestRecord> = {}): VerificationRequestRecord {
	return {
		id: '5',
		guildId,
		kind: 'Captcha',
		userId,
		memberRowId: '1',
		stageId: '1',
		moderatorId: null,
		channelId: null,
		trust: null,
		linkedAccounts: null,
		reason: null,
		createdAt: 1000,
		...overrides
	};
}

const trust = { kind: 'Trust', trust: 2, linkedAccounts: 1 } as const;

describe('parseVerificationRequest', () => {
	test('GIVEN a pass THEN it carries the member, the row, the stage and what the page measured', () => {
		const pass = { kind: 'Pass', guildId, userId, rowId: '1', stageId: '1' };
		expect(parseVerificationRequest(record(trust))).toEqual({ ok: true, value: { ...pass, measure: { trust: 2, linkedAccounts: 1 } } });
		expect(parseVerificationRequest(record())).toEqual({ ok: true, value: { ...pass, measure: null } });
	});

	test.each([
		['no member', { userId: null }],
		['no row', { memberRowId: null }],
		['no stage', { stageId: null }],
		['no trust', { ...trust, trust: null }],
		['a trust above the scale', { ...trust, trust: 4 }],
		['a negative count of accounts', { ...trust, linkedAccounts: -1 }]
	])('GIVEN a pass with %s THEN it is refused', (_, overrides) => {
		expect(parseVerificationRequest(record(overrides))).toMatchObject({ ok: false, error: { code: 'InvalidRequest' } });
	});

	test('GIVEN a verification or a kick without the moderator THEN it is refused', () => {
		expect(parseVerificationRequest(record({ kind: 'Verify' }))).toMatchObject({ ok: false, error: { code: 'InvalidRequest' } });
		expect(parseVerificationRequest(record({ kind: 'Kick' }))).toMatchObject({ ok: false, error: { code: 'InvalidRequest' } });
	});

	test('GIVEN a kick THEN its reason is trimmed and cut, an empty one is none', () => {
		const long = parseVerificationRequest(record({ kind: 'Kick', moderatorId, reason: ` ${'a'.repeat(600)} ` }));
		const empty = parseVerificationRequest(record({ kind: 'Kick', moderatorId, reason: '   ' }));

		expect(long.ok && long.value.kind === 'Kick' && long.value.reason?.length).toBe(500);
		expect(empty).toMatchObject({ ok: true, value: { reason: null } });
	});
});

describe('handleVerificationRequest', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		requests.clear();
		processed.clear();
		table.clear();
		member.joinedTimestamp = null;
		vi.mocked(fetchVerificationGuildMember).mockResolvedValue(member as never);
		state.config = createConfig([createStage('1', { challenge: 'Captcha' })]);
		Object.assign(container, {
			prisma: { orm: {} },
			redis: undefined,
			logger: { error: vi.fn(), debug: vi.fn() },
			gatewayClient: { guilds: { resolve: vi.fn(async () => guild) } }
		});
	});

	describe('a pass of the website', () => {
		const stageOf = (overrides: Partial<VerificationStage> = {}) => createStage('1', { challenge: 'Captcha', ...overrides });

		test('GIVEN a member who waits at a Captcha stage THEN they pass it, and the request is done', async () => {
			const row = addRow(createRow());
			requests.set('5', record());

			expect(await handleVerificationRequest('5')).toBe('Done');
			expect(passVerificationStageLocked).toHaveBeenCalledWith(member, state.config, stageOf(), row, null);
			expect(processed.get('5')).toBeNull();
		});

		test('GIVEN a Trust stage THEN what the page measured goes with the pass', async () => {
			state.config = createConfig([stageOf({ challenge: 'Trust' })]);
			addRow(createRow());
			requests.set('5', record(trust));

			expect(await handleVerificationRequest('5')).toBe('Done');
			expect(vi.mocked(passVerificationStageLocked).mock.calls[0][4]).toEqual({ trust: 2, linkedAccounts: 1 });
		});

		test('GIVEN the module off THEN the member still passes, and their time does not run out', async () => {
			state.config = createConfig([stageOf()], { verificationEnabled: false });
			addRow(createRow({ stageStartedAt: Date.now() - 20 * minute }));
			requests.set('5', record());

			expect(await handleVerificationRequest('5')).toBe('Done');
			expect(failVerificationStageLocked).not.toHaveBeenCalled();
		});

		test('GIVEN a member who left THEN the request ends with NotMember', async () => {
			addRow(createRow());
			vi.mocked(fetchVerificationGuildMember).mockResolvedValue(null);
			requests.set('5', record());

			expect(await handleVerificationRequest('5')).toBe('Failed');
			expect(processed.get('5')).toMatch(/^NotMember: /);
		});

		test.each<[string, { row?: Partial<VerificationMember>; stage?: Partial<VerificationStage>; request?: Partial<VerificationRequestRecord> }]>([
			['a row that no longer waits', { row: { status: 'Verified' } }],
			['the row of another member', { row: { userId: moderatorId } }],
			['the row of another guild', { row: { guildId: '1' } }],
			['a row on another stage', { row: { stageId: '2' } }],
			['a stage switched off', { stage: { enabled: false } }],
			['a stage whose challenge changed', { stage: { challenge: 'Button' } }],
			['a captcha for a stage that checks the trust', { stage: { challenge: 'Trust' } }],
			['a trust check for a captcha stage', { request: trust }],
			['a stage that waits for the onboarding of Discord', { stage: { trigger: 'NativeOnboarding' } }]
		])('GIVEN %s THEN nobody passes, and the request ends with Stale', async (_, overrides) => {
			addRow(createRow(overrides.row));
			state.config = createConfig([stageOf(overrides.stage)]);
			requests.set('5', record(overrides.request));

			expect(await handleVerificationRequest('5')).toBe('Failed');
			expect(passVerificationStageLocked).not.toHaveBeenCalled();
			expect(processed.get('5')).toMatch(/^Stale: /);
		});

		test('GIVEN a row of an earlier stay, before the member left and joined again THEN nobody passes nor fails', async () => {
			addRow(createRow({ stageStartedAt: Date.now() - 20 * minute }));
			member.joinedTimestamp = Date.now();
			requests.set('5', record());

			expect(await handleVerificationRequest('5')).toBe('Failed');
			expect(passVerificationStageLocked).not.toHaveBeenCalled();
			expect(failVerificationStageLocked).not.toHaveBeenCalled();
			expect(processed.get('5')).toMatch(/^Stale: /);
		});

		test('GIVEN a member whose time ran out THEN they fail the stage, and the request ends with Expired', async () => {
			const late = addRow(createRow({ stageStartedAt: Date.now() - 11 * minute }));
			requests.set('5', record());

			expect(await handleVerificationRequest('5')).toBe('Failed');
			expect(passVerificationStageLocked).not.toHaveBeenCalled();
			expect(failVerificationStageLocked).toHaveBeenCalledWith(guild, state.config, stageOf(), late, 'TimeLimit');
			expect(processed.get('5')).toMatch(/^Expired: /);
		});

		test('GIVEN a role Discord refuses THEN the request ends with Refused', async () => {
			addRow(createRow());
			requests.set('5', record());
			vi.mocked(passVerificationStageLocked).mockResolvedValueOnce({ kind: 'RoleRefused', error: 'Missing Permissions' });

			expect(await handleVerificationRequest('5')).toBe('Failed');
			expect(processed.get('5')).toBe('Refused: Missing Permissions');
		});
	});

	describe('a request of a moderator', () => {
		const verify = () => requests.set('5', record({ kind: 'Verify', moderatorId }));

		test('GIVEN a request brought twice at once THEN it is done once, on the row and the stay it was made for', async () => {
			verify();

			expect((await Promise.all([handleVerificationRequest('5'), handleVerificationRequest('5')])).sort()).toEqual(['Claimed', 'Done']);
			expect(letInVerificationMember).toHaveBeenCalledTimes(1);
			expect(letInVerificationMember).toHaveBeenCalledWith(guildId, userId, moderatorId, { memberRowId: '1', requestedAt: 1000 });
			expect(processed.get('5')).toBeNull();
		});

		test('GIVEN a request being done THEN it is not marked done before, so a process that stops meanwhile loses nothing', async () => {
			verify();
			vi.mocked(letInVerificationMember).mockImplementationOnce(async () => {
				expect(processed.has('5')).toBe(false);
				return { ok: true, value: { changed: false } };
			});

			expect(await handleVerificationRequest('5')).toBe('Done');
			expect(processed.has('5')).toBe(true);
		});

		test('GIVEN a request another process holds, or one that was done THEN it does nothing', async () => {
			verify();
			Object.assign(container, { redis: { status: 'ready', set: vi.fn(async () => null), eval: vi.fn() } });
			expect(await handleVerificationRequest('5')).toBe('Claimed');
			expect(letInVerificationMember).not.toHaveBeenCalled();

			Object.assign(container, { redis: undefined });
			await handleVerificationRequest('5');
			expect(await handleVerificationRequest('5')).toBe('Claimed');
			expect(letInVerificationMember).toHaveBeenCalledTimes(1);
		});

		test('GIVEN a request that cannot be done THEN why is written to it', async () => {
			requests.set('5', record({ kind: 'Kick', moderatorId }));
			vi.mocked(kickVerificationMember).mockResolvedValueOnce({
				ok: false,
				error: { code: 'NotMember', detail: 'The member is not in the guild.' }
			});

			expect(await handleVerificationRequest('5')).toBe('Failed');
			expect(processed.get('5')).toBe('NotMember: The member is not in the guild.');
		});

		test('GIVEN a request that is not valid THEN it is not run, and why is written to it', async () => {
			requests.set('5', record({ kind: 'Verify' }));

			expect(await handleVerificationRequest('5')).toBe('Failed');
			expect(letInVerificationMember).not.toHaveBeenCalled();
			expect(processed.get('5')).toMatch(/^InvalidRequest: /);
		});

		test('GIVEN a request that throws THEN it is logged and marked as failed', async () => {
			verify();
			vi.mocked(letInVerificationMember).mockRejectedValueOnce(new Error('boom'));

			expect(await handleVerificationRequest('5')).toBe('Failed');
			expect(container.logger.error).toHaveBeenCalledTimes(1);
			expect(processed.get('5')).toMatch(/^Failed: /);
		});

		test('GIVEN a request to post the message THEN it goes to the channel it names', async () => {
			requests.set('5', record({ kind: 'PostMessage', userId: null, memberRowId: null, stageId: null, channelId: '700' }));

			expect(await handleVerificationRequest('5')).toBe('Done');
			expect(postVerificationMessage).toHaveBeenCalledWith(guildId, '700');
		});
	});
});
