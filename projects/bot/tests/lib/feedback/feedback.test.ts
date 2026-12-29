import { downloadFeedbackImages, sendFeedback } from '#lib/feedback/feedback';
import { isSentryInitialized, Sentry } from '@wolfstar/shared-http-pieces';

vi.mock('@wolfstar/shared-http-pieces', async (original) => {
	const actual = await original<{ Sentry: object }>();
	return {
		...actual,
		isSentryInitialized: vi.fn(() => true),
		Sentry: { ...actual.Sentry, captureFeedback: vi.fn(), getClient: vi.fn() }
	};
});

type Hook = (event: { event_id?: string }, response: { statusCode?: number } | undefined) => void;

/** A Sentry client whose ingest answers with `statusCode` for every event it is given, or never when it is `null`. */
function mockClient(statusCode: number | null) {
	let hook: Hook = () => {};
	vi.mocked(Sentry.getClient).mockReturnValue({
		on: (_name: string, callback: Hook) => {
			hook = callback;
			return () => {};
		}
	} as never);
	vi.mocked(Sentry.captureFeedback).mockImplementation(() => {
		if (statusCode !== null) {
			queueMicrotask(() => hook({ event_id: 'abc' }, { statusCode }));
		}
		return 'abc';
	});
}

const feedback = { message: 'Hello', user: { id: '1', username: 'wolf' }, guildId: '2', channelId: '3' };
const image = { filename: 'a.png', data: new Uint8Array([1]), contentType: 'image/png' };

describe('sendFeedback', () => {
	beforeEach(() => {
		vi.mocked(isSentryInitialized).mockReturnValue(true);
	});

	test('GIVEN an ingest that accepts THEN it is delivered, with the user, the place and the images', async () => {
		mockClient(200);
		await expect(sendFeedback(feedback, [image])).resolves.toBe('delivered');

		expect(Sentry.captureFeedback).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'Hello', name: 'wolf', tags: { user_id: '1', guild: '2', channel: '3' } }),
			{ captureContext: { user: { id: '1', username: 'wolf' } }, attachments: [image] }
		);
	});

	test('GIVEN a feedback sent outside a server THEN it has no server nor channel', async () => {
		mockClient(200);
		await sendFeedback({ ...feedback, guildId: null, channelId: null }, []);

		expect(vi.mocked(Sentry.captureFeedback).mock.calls[0]![0].tags).toEqual({ user_id: '1' });
	});

	test('GIVEN an ingest that refuses THEN it is rejected', async () => {
		mockClient(403);
		await expect(sendFeedback(feedback, [])).resolves.toBe('rejected');
	});

	test('GIVEN an ingest that never answers THEN it is unconfirmed after the wait', async () => {
		vi.useFakeTimers();
		try {
			mockClient(null);
			const result = sendFeedback(feedback, []);
			await vi.advanceTimersByTimeAsync(10_000);
			await expect(result).resolves.toBe('unconfirmed');
		} finally {
			vi.useRealTimers();
		}
	});

	test('GIVEN no Sentry THEN nothing is captured', async () => {
		vi.mocked(isSentryInitialized).mockReturnValue(false);
		vi.mocked(Sentry.captureFeedback).mockClear();
		await expect(sendFeedback(feedback, [])).resolves.toBe('unavailable');
		expect(Sentry.captureFeedback).not.toHaveBeenCalled();
	});
});

describe('downloadFeedbackImages', () => {
	afterEach(() => vi.unstubAllGlobals());

	const attachment = (id: string, content_type = 'image/png', url = 'https://cdn.discordapp.com/a.png') =>
		({ id, filename: `${id}.png`, url, size: 4, content_type }) as never;

	test('GIVEN images on the CDN of Discord THEN it reads them', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4])))
		);
		const result = await downloadFeedbackImages([attachment('1'), attachment('2')]);

		expect(result).toMatchObject({ ok: true, images: [{ filename: '1.png', contentType: 'image/png' }, { filename: '2.png' }] });
	});

	test('GIVEN a file that is not an image THEN none is taken', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(new Uint8Array([1])))
		);
		await expect(downloadFeedbackImages([attachment('1'), attachment('2', 'application/pdf')])).resolves.toEqual({ ok: false });
	});

	test('GIVEN a URL that is not Discord THEN nothing is fetched', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		await expect(downloadFeedbackImages([attachment('1', 'image/png', 'https://evil.example/a.png')])).resolves.toEqual({ ok: false });
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
