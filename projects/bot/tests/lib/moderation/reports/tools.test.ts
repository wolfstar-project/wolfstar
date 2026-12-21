import { getReportMenu, renderReport } from '#lib/moderation/reports/render';
import { closeReportLogMessage } from '#lib/moderation/reports/review';
import { addReportNote, claimReportFor, releaseReportFor, removeReportNote, reopenReportFor } from '#lib/moderation/reports/tools';
import { container } from '@wolfstar/http-framework';
import type { APIMessageTopLevelComponent } from 'discord-api-types/v10';
import { setTimeout as sleep } from 'node:timers/promises';
import {
	claimReport,
	countReportNotes,
	createReportNote,
	deleteReportNote,
	fetchReport,
	fetchReportNote,
	MaximumReportNotes,
	releaseReportClaim,
	reopenDismissedReport
} from 'wolfstar-database';
import type { Report, ReportNote } from 'wolfstar-database';
import { fetchGuildTranslator } from '#lib/moderation/reports/submit';
import { readTimeFormat } from '#utils/functions';

vi.mock('#lib/moderation/reports/submit', async (original) => ({
	...(await original<object>()),
	fetchGuildTranslator: vi.fn()
}));

vi.mock('#utils/functions', async (original) => ({
	...(await original<object>()),
	readTimeFormat: vi.fn()
}));

vi.mock('wolfstar-database', async (original) => ({
	...(await original<object>()),
	claimReport: vi.fn(),
	countReportNotes: vi.fn(),
	createReportNote: vi.fn(),
	deleteReportNote: vi.fn(),
	fetchReport: vi.fn(),
	fetchReportNote: vi.fn(),
	releaseReportClaim: vi.fn(),
	reopenDismissedReport: vi.fn()
}));

const guildId = '254360814063058944';
const reportId = '42';
const moderatorId = '242043489611808770';
const otherId = '242043489611808771';

function createReport(overrides: Partial<Report> = {}): Report {
	return {
		id: reportId,
		guildId,
		reporterId: '242043489611808769',
		targetId: '266624760782258186',
		targetTag: '@target',
		channelId: null,
		messageId: null,
		reason: 'spam',
		content: null,
		attachments: [],
		anonymous: false,
		status: 'Open',
		action: null,
		caseId: null,
		moderatorId: null,
		createdAt: 1_700_000_000_000,
		closedAt: null,
		// Without its message, nothing is sent to Discord after a write:
		logChannelId: null,
		logMessageId: null,
		claimedBy: null,
		claimedAt: null,
		reopenedBy: null,
		reopenedAt: null,
		...overrides
	};
}

const note = (authorId: string): ReportNote => ({ id: '7', reportId, guildId, authorId, content: 'Seen before', createdAt: 1 });
const notAdministrator = async () => false;
const administrator = async () => true;

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(fetchReport).mockResolvedValue(createReport());
	Object.assign(container, { prisma: { orm: {} }, logger: { debug: vi.fn(), error: vi.fn() } });
});

describe('claimReportFor', () => {
	test('GIVEN a report nobody holds THEN it is claimed, on the condition that nobody holds it still', async () => {
		vi.mocked(claimReport).mockResolvedValue(true);
		vi.mocked(fetchReport).mockResolvedValue(createReport({ claimedBy: moderatorId, claimedAt: 2 }));

		const outcome = await claimReportFor({ report: createReport(), moderatorId, takeOverFrom: null });

		expect(outcome).toEqual({ kind: 'done', value: expect.objectContaining({ claimedBy: moderatorId }) });
		expect(claimReport).toHaveBeenCalledWith(container.prisma, guildId, reportId, moderatorId, null);
	});

	test('GIVEN a report another moderator holds THEN it is only taken over when the take over is confirmed', async () => {
		const report = createReport({ claimedBy: otherId, claimedAt: 1 });

		expect(await claimReportFor({ report, moderatorId, takeOverFrom: null })).toEqual({
			kind: 'refused',
			failure: { code: 'claimed', claimedBy: otherId }
		});
		expect(claimReport).not.toHaveBeenCalled();

		vi.mocked(claimReport).mockResolvedValue(true);
		vi.mocked(fetchReport).mockResolvedValue(createReport({ claimedBy: moderatorId }));
		expect((await claimReportFor({ report, moderatorId, takeOverFrom: otherId })).kind).toBe('done');
		expect(claimReport).toHaveBeenCalledWith(container.prisma, guildId, reportId, moderatorId, otherId);
	});

	test('GIVEN a take over confirmed from somebody who no longer holds the claim THEN it is refused as changed', async () => {
		const changed = { kind: 'refused', failure: { code: 'changed' } };

		// Another moderator took it meanwhile:
		const held = createReport({ claimedBy: otherId, claimedAt: 1 });
		expect(await claimReportFor({ report: held, moderatorId, takeOverFrom: '242043489611808772' })).toEqual(changed);
		// It was released meanwhile:
		expect(await claimReportFor({ report: createReport(), moderatorId, takeOverFrom: otherId })).toEqual(changed);
		expect(claimReport).not.toHaveBeenCalled();
	});

	test('GIVEN a claim another moderator made at the same time THEN it is refused as changed', async () => {
		vi.mocked(claimReport).mockResolvedValue(false);
		vi.mocked(fetchReport).mockResolvedValue(createReport({ claimedBy: otherId }));

		expect(await claimReportFor({ report: createReport(), moderatorId, takeOverFrom: null })).toEqual({
			kind: 'refused',
			failure: { code: 'changed' }
		});
	});

	test('GIVEN a closed report THEN it cannot be claimed', async () => {
		expect(await claimReportFor({ report: createReport({ status: 'Dismissed' }), moderatorId, takeOverFrom: otherId })).toEqual({
			kind: 'refused',
			failure: { code: 'closed' }
		});
	});

	test('GIVEN a report the moderator holds already THEN nothing is written', async () => {
		const report = createReport({ claimedBy: moderatorId, claimedAt: 1 });

		expect(await claimReportFor({ report, moderatorId, takeOverFrom: null })).toEqual({ kind: 'done', value: report });
		expect(claimReport).not.toHaveBeenCalled();
	});
});

describe('releaseReportFor', () => {
	test('GIVEN the moderator who holds the claim THEN it is released', async () => {
		vi.mocked(releaseReportClaim).mockResolvedValue(true);
		vi.mocked(fetchReport).mockResolvedValue(createReport());

		const outcome = await releaseReportFor({ report: createReport({ claimedBy: moderatorId }), moderatorId, isAdministrator: notAdministrator });

		expect(outcome.kind).toBe('done');
		expect(releaseReportClaim).toHaveBeenCalledWith(container.prisma, guildId, reportId, moderatorId);
	});

	test('GIVEN another moderator THEN only an administrator releases the claim', async () => {
		const report = createReport({ claimedBy: otherId });

		expect(await releaseReportFor({ report, moderatorId, isAdministrator: notAdministrator })).toEqual({
			kind: 'refused',
			failure: { code: 'notClaimer', claimedBy: otherId }
		});

		vi.mocked(releaseReportClaim).mockResolvedValue(true);
		vi.mocked(fetchReport).mockResolvedValue(createReport());
		expect((await releaseReportFor({ report, moderatorId, isAdministrator: administrator })).kind).toBe('done');
	});

	test('GIVEN a report nobody holds, or a closed one THEN there is nothing to release', async () => {
		expect(await releaseReportFor({ report: createReport(), moderatorId, isAdministrator: administrator })).toEqual({
			kind: 'refused',
			failure: { code: 'notClaimed' }
		});
		// A closed report keeps its claim, as a record of who handled it:
		expect(
			await releaseReportFor({
				report: createReport({ status: 'Actioned', claimedBy: moderatorId }),
				moderatorId,
				isAdministrator: administrator
			})
		).toEqual({ kind: 'refused', failure: { code: 'closed' } });
		expect(releaseReportClaim).not.toHaveBeenCalled();
	});
});

describe('reopenReportFor', () => {
	test('GIVEN a dismissed report THEN it is opened again in the name of the moderator', async () => {
		vi.mocked(reopenDismissedReport).mockResolvedValue(true);
		vi.mocked(fetchReport).mockResolvedValue(createReport({ reopenedBy: moderatorId, reopenedAt: 3 }));

		const outcome = await reopenReportFor({ report: createReport({ status: 'Dismissed', moderatorId: otherId }), moderatorId });

		expect(outcome).toEqual({ kind: 'done', value: expect.objectContaining({ status: 'Open', reopenedBy: moderatorId }) });
		expect(reopenDismissedReport).toHaveBeenCalledWith(container.prisma, guildId, reportId, moderatorId);
	});

	test.each(['Open', 'Actioned'] as const)('GIVEN a report that is %s THEN it is refused as not dismissed', async (status) => {
		expect(await reopenReportFor({ report: createReport({ status }), moderatorId })).toEqual({
			kind: 'refused',
			failure: { code: 'notDismissed' }
		});
		expect(reopenDismissedReport).not.toHaveBeenCalled();
	});

	test('GIVEN a report another moderator opened again first THEN it is refused as not dismissed', async () => {
		vi.mocked(reopenDismissedReport).mockResolvedValue(false);
		vi.mocked(fetchReport).mockResolvedValue(createReport());

		expect(await reopenReportFor({ report: createReport({ status: 'Dismissed' }), moderatorId })).toEqual({
			kind: 'refused',
			failure: { code: 'notDismissed' }
		});
	});
});

describe('notes', () => {
	test('GIVEN a note THEN it is written in the name of its author', async () => {
		vi.mocked(createReportNote).mockResolvedValue({ kind: 'created', note: note(moderatorId) });
		vi.mocked(fetchReport).mockResolvedValue(createReport());

		expect(await addReportNote({ report: createReport(), authorId: moderatorId, content: 'Seen before' })).toEqual({
			kind: 'done',
			value: note(moderatorId)
		});
		expect(createReportNote).toHaveBeenCalledWith(container.prisma, guildId, reportId, moderatorId, 'Seen before');
	});

	test('GIVEN a report that holds the most notes THEN a new one is refused', async () => {
		vi.mocked(createReportNote).mockResolvedValue({ kind: 'full' });

		expect(await addReportNote({ report: createReport(), authorId: moderatorId, content: 'One more' })).toEqual({
			kind: 'refused',
			failure: { code: 'tooManyNotes' }
		});
	});

	test('GIVEN the note of another moderator THEN only an administrator deletes it', async () => {
		vi.mocked(fetchReportNote).mockResolvedValue(note(otherId));
		vi.mocked(deleteReportNote).mockResolvedValue(true);

		expect(await removeReportNote({ report: createReport(), noteId: '7', moderatorId, isAdministrator: notAdministrator })).toEqual({
			kind: 'refused',
			failure: { code: 'notAuthor' }
		});
		expect(deleteReportNote).not.toHaveBeenCalled();

		expect((await removeReportNote({ report: createReport(), noteId: '7', moderatorId, isAdministrator: administrator })).kind).toBe('done');
		expect(deleteReportNote).toHaveBeenCalledWith(container.prisma, guildId, reportId, '7');
	});

	test('GIVEN the author THEN their note is deleted without asking whether they are an administrator', async () => {
		const isAdministrator = vi.fn(notAdministrator);
		vi.mocked(fetchReportNote).mockResolvedValue(note(moderatorId));
		vi.mocked(deleteReportNote).mockResolvedValue(true);

		expect((await removeReportNote({ report: createReport(), noteId: '7', moderatorId, isAdministrator })).kind).toBe('done');
		expect(isAdministrator).not.toHaveBeenCalled();
	});

	test('GIVEN a note that is not one of the report THEN it is not found', async () => {
		vi.mocked(fetchReportNote).mockResolvedValue(null);

		expect(await removeReportNote({ report: createReport(), noteId: '8', moderatorId, isAdministrator: administrator })).toEqual({
			kind: 'refused',
			failure: { code: 'noteNotFound' }
		});
	});
});

/** A Redis that only knows what the locks use of it, as in the tests of the locks. */
function createRedis() {
	const store = new Map<string, string>();
	return {
		status: 'ready',
		set: (key: string, value: string) => Promise.resolve(store.has(key) ? null : (store.set(key, value), 'OK')),
		eval: (_script: string, _keys: number, key: string, token: string) => Promise.resolve(store.get(key) === token && store.delete(key) ? 1 : 0)
	};
}

describe('the message of a report', () => {
	const t = ((key: string) => key) as never;
	const logged = { logChannelId: '254360814063058945', logMessageId: '254360814063058946' };
	const original = { redis: container.redis, gatewayClient: container.gatewayClient };

	afterAll(() => {
		Object.assign(container, original);
	});

	test('GIVEN a close while a note renders the post from an open report THEN the post keeps its status', async () => {
		const open = createReport(logged);
		let components: ReadonlyArray<APIMessageTopLevelComponent> = renderReport(t, open, null).components!;
		Object.assign(container, {
			redis: createRedis(),
			gatewayClient: {
				api: {
					channels: {
						getMessage: async () => ({ components }),
						editMessage: async (_channel: string, _message: string, body: { components: ReadonlyArray<APIMessageTopLevelComponent> }) => {
							components = body.components;
						}
					}
				}
			}
		});
		vi.mocked(fetchGuildTranslator).mockResolvedValue(t);
		vi.mocked(readTimeFormat).mockResolvedValue('ShortDateTime');
		vi.mocked(countReportNotes).mockResolvedValue(1);
		vi.mocked(createReportNote).mockResolvedValue({ kind: 'created', note: note(moderatorId) });
		// The render reads the report while it is open, and is slow to edit the post:
		vi.mocked(fetchReport).mockImplementation(async () => {
			await sleep(100);
			return open;
		});

		const noted = addReportNote({ report: open, authorId: moderatorId, content: 'Seen before' });
		await sleep(20);
		await closeReportLogMessage(open, 'Dismissed by a moderator', getReportMenu(t, { id: reportId, status: 'Dismissed' }));
		await noted;

		expect(JSON.stringify(components)).toContain('Dismissed by a moderator');
	});
});

describe('the notes of a report', () => {
	const original = container.redis;

	afterAll(() => {
		container.redis = original;
	});

	test('GIVEN two notes written at once on a report one note short of full THEN only one is kept', async () => {
		container.redis = createRedis() as never;
		let stored = MaximumReportNotes - 1;
		// Counts, then writes a moment later, as the transaction of the storage does:
		vi.mocked(createReportNote).mockImplementation(async () => {
			const count = stored;
			await sleep(60);
			if (count >= MaximumReportNotes) {
				return { kind: 'full' };
			}
			stored = count + 1;
			return { kind: 'created', note: note(moderatorId) };
		});

		const outcomes = await Promise.all([
			addReportNote({ report: createReport(), authorId: moderatorId, content: 'First' }),
			addReportNote({ report: createReport(), authorId: otherId, content: 'Second' })
		]);

		expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['done', 'refused']);
		expect(stored).toBe(MaximumReportNotes);
	});
});
