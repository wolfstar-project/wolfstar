import { resolveReportTool } from '#lib/api/reports';
import { addReportNote, claimReportFor, releaseReportFor, removeReportNote, reopenReportFor } from '#lib/moderation/reports/tools';
import { UserRoute as ClaimDeleteRoute } from '#root/routes/guilds/[guild]/reports/[report]/claim.delete';
import { UserRoute as ClaimPostRoute } from '#root/routes/guilds/[guild]/reports/[report]/claim.post';
import { UserRoute as NotesGetRoute } from '#root/routes/guilds/[guild]/reports/[report]/notes.get';
import { UserRoute as NotesPostRoute } from '#root/routes/guilds/[guild]/reports/[report]/notes.post';
import { UserRoute as NoteDeleteRoute } from '#root/routes/guilds/[guild]/reports/[report]/notes/[note].delete';
import { UserRoute as ReopenPostRoute } from '#root/routes/guilds/[guild]/reports/[report]/reopen.post';
import { container } from '@wolfstar/http-framework';
import { fetchReportNotes } from 'wolfstar-database';
import type { Report, ReportNote } from 'wolfstar-database';

// The authentication and the rate limits are the ones of every route, the routes are what is tested here:
vi.mock('#lib/api/utils', async (original) => ({
	...(await original<object>()),
	authenticated: () => () => undefined,
	ratelimit: () => () => undefined
}));
vi.mock('#lib/api/reports', async (original) => ({
	...(await original<object>()),
	resolveReportTool: vi.fn()
}));
vi.mock('#lib/moderation/reports/tools', async (original) => ({
	...(await original<object>()),
	addReportNote: vi.fn(),
	claimReportFor: vi.fn(),
	releaseReportFor: vi.fn(),
	removeReportNote: vi.fn(),
	reopenReportFor: vi.fn()
}));
vi.mock('wolfstar-database', async (original) => ({
	...(await original<object>()),
	fetchReportNotes: vi.fn()
}));

const guildId = '254360814063058944';
const reportId = '42';
const moderatorId = '242043489611808770';
const otherId = '242043489611808771';

const report: Report = {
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
	logChannelId: null,
	logMessageId: null,
	claimedBy: null,
	claimedAt: null,
	reopenedBy: null,
	reopenedAt: null
};

const note: ReportNote = { id: '7', reportId, guildId, authorId: moderatorId, content: 'Seen before', createdAt: Date.UTC(2026, 11, 20) };
const actor = { moderatorId, isAdministrator: async () => false };

interface FakeResponse {
	statusCode: number;
	body: unknown;
	ended: boolean;
	status: (code: number) => FakeResponse;
	json: (body: unknown) => FakeResponse;
	end: () => FakeResponse;
}

function createResponse(): FakeResponse {
	const response: FakeResponse = {
		statusCode: 200,
		body: undefined,
		ended: false,
		status: (code) => {
			response.statusCode = code;
			return response;
		},
		json: (body) => {
			response.body = body;
			return response;
		},
		end: () => {
			response.ended = true;
			return response;
		}
	};
	return response;
}

/**
 * A route, of which only `run` is called.
 */
interface RouteUnderTest {
	prototype: { run(request: never, response: never): Promise<object | void> };
}

async function run(route: RouteUnderTest, options: { body?: unknown; note?: string } = {}) {
	const request = {
		params: { guild: guildId, report: reportId, note: options.note },
		auth: { id: moderatorId },
		readBodyJson: async () => options.body
	};
	const response = createResponse();
	await route.prototype.run.call({} as never, request as never, response as never);
	return response;
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(resolveReportTool).mockResolvedValue({ report, actor });
	Object.assign(container, { prisma: { orm: {} } });
});

describe('a report that cannot be resolved', () => {
	test.each([ClaimPostRoute, ClaimDeleteRoute, ReopenPostRoute, NotesGetRoute, NotesPostRoute, NoteDeleteRoute])(
		'GIVEN a request the resolver answered THEN %o does nothing more',
		async (route) => {
			vi.mocked(resolveReportTool).mockResolvedValue(null);

			const response = await run(route, { body: { content: 'x', takeOver: true }, note: '7' });

			expect(response.body).toBeUndefined();
			expect(
				[claimReportFor, releaseReportFor, reopenReportFor, addReportNote, removeReportNote, fetchReportNotes].map(
					(fn) => vi.mocked(fn).mock.calls.length
				)
			).toEqual([0, 0, 0, 0, 0, 0]);
		}
	);
});

describe('POST /guilds/:guild/reports/:report/claim', () => {
	test('GIVEN no body THEN the report is claimed with no take over, and the claim is answered', async () => {
		vi.mocked(claimReportFor).mockResolvedValue({
			kind: 'done',
			value: { ...report, claimedBy: moderatorId, claimedAt: Date.UTC(2026, 11, 20) }
		});

		const response = await run(ClaimPostRoute, { body: null });

		expect(claimReportFor).toHaveBeenCalledWith({ report, moderatorId, takeOverFrom: null });
		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			id: reportId,
			status: 'Open',
			claimedBy: moderatorId,
			claimedAt: '2026-12-20T00:00:00.000Z',
			reopenedBy: null,
			reopenedAt: null
		});
	});

	test('GIVEN a report another moderator holds THEN 409 says who, and a confirmed take over is passed on', async () => {
		vi.mocked(claimReportFor).mockResolvedValue({ kind: 'refused', failure: { code: 'claimed', claimedBy: otherId } });

		const response = await run(ClaimPostRoute, { body: { takeOverFrom: otherId } });

		expect(claimReportFor).toHaveBeenCalledWith({ report, moderatorId, takeOverFrom: otherId });
		expect(response.statusCode).toBe(409);
		expect(response.body).toEqual({ code: 'claimed', claimedBy: otherId });
	});

	test('GIVEN a body that cannot be read THEN 400 lists what is wrong and nothing is claimed', async () => {
		const response = await run(ClaimPostRoute, { body: { takeOverFrom: true } });

		expect(response.statusCode).toBe(400);
		expect(response.body).toEqual({ code: 'invalidBody', errors: [expect.stringMatching(/^takeOverFrom: /)] });
		expect(claimReportFor).not.toHaveBeenCalled();
	});
});

describe('DELETE /guilds/:guild/reports/:report/claim', () => {
	test('GIVEN the claim is released THEN 204', async () => {
		vi.mocked(releaseReportFor).mockResolvedValue({ kind: 'done', value: report });

		const response = await run(ClaimDeleteRoute);

		expect(releaseReportFor).toHaveBeenCalledWith({ report, ...actor });
		expect(response.statusCode).toBe(204);
		expect(response.ended).toBe(true);
	});

	test('GIVEN a claim of another moderator THEN 403 says who holds it', async () => {
		vi.mocked(releaseReportFor).mockResolvedValue({ kind: 'refused', failure: { code: 'notClaimer', claimedBy: otherId } });

		const response = await run(ClaimDeleteRoute);

		expect(response.statusCode).toBe(403);
		expect(response.body).toEqual({ code: 'notClaimer', claimedBy: otherId });
	});
});

describe('POST /guilds/:guild/reports/:report/reopen', () => {
	test('GIVEN a report that is not dismissed THEN 409 notDismissed', async () => {
		vi.mocked(reopenReportFor).mockResolvedValue({ kind: 'refused', failure: { code: 'notDismissed' } });

		const response = await run(ReopenPostRoute);

		expect(reopenReportFor).toHaveBeenCalledWith({ report, moderatorId });
		expect(response.statusCode).toBe(409);
		expect(response.body).toEqual({ code: 'notDismissed' });
	});

	test('GIVEN a dismissed report THEN it is open again, in the name of the moderator', async () => {
		vi.mocked(reopenReportFor).mockResolvedValue({
			kind: 'done',
			value: { ...report, reopenedBy: moderatorId, reopenedAt: Date.UTC(2026, 11, 20) }
		});

		const response = await run(ReopenPostRoute);

		expect(response.statusCode).toBe(200);
		expect(response.body).toMatchObject({ status: 'Open', reopenedBy: moderatorId, reopenedAt: '2026-12-20T00:00:00.000Z' });
	});
});

describe('notes', () => {
	test('GIVEN GET THEN the notes are listed with their author and time', async () => {
		vi.mocked(fetchReportNotes).mockResolvedValue([note]);

		const response = await run(NotesGetRoute);

		expect(fetchReportNotes).toHaveBeenCalledWith(container.prisma.orm, guildId, reportId);
		expect(response.body).toEqual({
			notes: [{ id: '7', reportId, authorId: moderatorId, content: 'Seen before', createdAt: '2026-12-20T00:00:00.000Z' }]
		});
	});

	test('GIVEN POST THEN the note is written in the name of the member and answered 201', async () => {
		vi.mocked(addReportNote).mockResolvedValue({ kind: 'done', value: note });

		const response = await run(NotesPostRoute, { body: { content: ' Seen before ' } });

		expect(addReportNote).toHaveBeenCalledWith({ report, authorId: moderatorId, content: 'Seen before' });
		expect(response.statusCode).toBe(201);
		expect(response.body).toMatchObject({ id: '7', authorId: moderatorId });
	});

	test('GIVEN POST with a note that is too long THEN 400 and nothing is written', async () => {
		const response = await run(NotesPostRoute, { body: { content: 'x'.repeat(1001) } });

		expect(response.statusCode).toBe(400);
		expect(response.body).toEqual({ code: 'invalidBody', errors: [expect.stringMatching(/^content: /)] });
		expect(addReportNote).not.toHaveBeenCalled();
	});

	test('GIVEN POST on a report that holds the most notes THEN 409 tooManyNotes', async () => {
		vi.mocked(addReportNote).mockResolvedValue({ kind: 'refused', failure: { code: 'tooManyNotes' } });

		const response = await run(NotesPostRoute, { body: { content: 'One more' } });

		expect(response.statusCode).toBe(409);
		expect(response.body).toEqual({ code: 'tooManyNotes' });
	});

	test('GIVEN DELETE of a note THEN it is deleted for the member, or refused with its code', async () => {
		vi.mocked(removeReportNote).mockResolvedValue({ kind: 'done', value: note });
		const deleted = await run(NoteDeleteRoute, { note: '7' });

		expect(removeReportNote).toHaveBeenCalledWith({ report, noteId: '7', ...actor });
		expect(deleted.statusCode).toBe(204);

		vi.mocked(removeReportNote).mockResolvedValue({ kind: 'refused', failure: { code: 'notAuthor' } });
		const refused = await run(NoteDeleteRoute, { note: '7' });
		expect(refused.statusCode).toBe(403);
		expect(refused.body).toEqual({ code: 'notAuthor' });

		vi.mocked(removeReportNote).mockResolvedValue({ kind: 'refused', failure: { code: 'noteNotFound' } });
		expect((await run(NoteDeleteRoute, { note: '8' })).statusCode).toBe(404);
	});
});
