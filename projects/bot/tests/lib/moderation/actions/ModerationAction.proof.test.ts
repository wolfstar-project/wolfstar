import { ModerationActionBan } from '#lib/moderation/actions/ModerationActionBan';
import type { ModerationAction } from '#lib/moderation/actions/base/ModerationAction';
import { TypeVariation } from '#utils/moderationConstants';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import moderationStrings from '../../../../src/locales/en-US/commands/moderation.json' with { type: 'json' };
import { ComponentType, MessageFlags, type APIAttachment } from 'discord-api-types/v10';

vi.mock('#lib/moderation/common', async (original) => ({
	...(await original<typeof import('#lib/moderation/common')>()),
	fetchGuildT: async () => (key: string, options?: Record<string, unknown>) => (options?.url ? `${key} ${String(options.url)}` : key)
}));
vi.mock('#lib/moderation/appeals', async (original) => ({
	...(await original<typeof import('#lib/moderation/appeals')>()),
	shouldLinkAppeal: async () => true,
	getAppealUrl: (guildId: string) => `https://wolfstar.rocks/app/appeal/${guildId}`
}));

const guild = { id: '254360814063058944', name: 'Laboratory' };
/** The signature of a PNG file, the type the fixtures declare. */
const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

const image = (overrides: Partial<APIAttachment> = {}) =>
	({
		id: '1',
		filename: 'screenshot.PNG',
		size: 2048,
		url: 'https://cdn.discordapp.com/attachments/1/2/screenshot.PNG?ex=1',
		proxy_url: 'https://media.discordapp.net/attachments/1/2/screenshot.PNG',
		content_type: 'image/png',
		...overrides
	}) as APIAttachment;

type Sent = {
	components: { type: number; components: { type: number; content?: string; items?: unknown[] }[] }[];
	files?: { name: string; data: Buffer; contentType?: string }[];
	flags: number;
};

describe('the direct message of a case', () => {
	const send = vi.fn<(message: Sent) => Promise<void>>();
	const fetchMock = vi.fn();
	let action: ModerationActionBan;

	const tell = (data: ModerationAction.Data<never>, undo = false) => {
		const entry = {
			userId: '266624760782258186',
			type: TypeVariation.Ban,
			duration: null,
			reason: 'Spam',
			isUndo: () => undo,
			fetchUser: async () => ({ send })
		};
		const run = (action as unknown as { sendDirectMessage: (...args: unknown[]) => Promise<void> }).sendDirectMessage;
		return run.call(action, guild, entry, { sendDirectMessage: true, ...data });
	};
	const textOf = (message: Sent) =>
		message.components[0]!.components.filter((component) => component.type === ComponentType.TextDisplay)
			.map((component) => component.content)
			.join('\n');

	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubGlobal('fetch', fetchMock);
		fetchMock.mockImplementation(async () => new Response(pngBytes));
		send.mockResolvedValue(undefined);
		Object.assign(container, { logger: { error: vi.fn(), debug: vi.fn(), warn: vi.fn() } });
		action = new ModerationActionBan();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	test('GIVEN a case the guild takes appeals for THEN the page is a masked link, not a bare URL', async () => {
		await tell({});

		const text = textOf(send.mock.calls[0]![0]);
		expect(text).toContain('moderationDmAppeal https://wolfstar.rocks/app/appeal/254360814063058944');
		expect(send.mock.calls[0]![0].files).toBeUndefined();
	});

	test('GIVEN the text of the appeal THEN it is a masked link to the page', () => {
		expect(moderationStrings.moderationDmAppeal).toMatch(/\[[^\]]+\]\(\{\{url\}\}\)/);
	});

	test('GIVEN a proof THEN the image is sent with the message, hidden behind a spoiler, between the duration and the reason', async () => {
		await tell({ proof: image() });

		const message = send.mock.calls[0]![0];
		const [head, gallery, tail] = message.components[0]!.components;
		expect(message.flags).toBe(MessageFlags.IsComponentsV2);
		expect(head).toMatchObject({ type: ComponentType.TextDisplay });
		expect(head!.content).toMatch(/moderationDmDuration[\s\S]*moderationDmProof$/);
		expect(gallery).toMatchObject({
			type: ComponentType.MediaGallery,
			items: [{ media: { url: 'attachment://proof.png' }, spoiler: true, description: 'commands/moderation:moderationDmProofDescription' }]
		});
		expect(tail!.content).toMatch(/^commands\/moderation:moderationDmReason/);
		expect(message.files).toEqual([{ name: 'proof.png', data: Buffer.from(pngBytes), contentType: 'image/png' }]);
	});

	describe('with the CDN set up', () => {
		const proofKey = 'proofs/0123456789abcdef0123456789abcdef.png';

		beforeEach(() => {
			vi.stubEnv('CDN_UPLOAD_TOKEN', 'x'.repeat(32));
		});

		const answerUpload = (response: () => Response) =>
			fetchMock.mockImplementation(async (url: URL | string) =>
				String(url).startsWith('https://cdn.wolfstar.rocks/') ? response() : new Response(pngBytes)
			);
		const uploads = () => fetchMock.mock.calls.filter(([url]) => String(url) === 'https://cdn.wolfstar.rocks/proofs');

		test('GIVEN a proof THEN it is uploaded and the message links it, with no file of its own', async () => {
			answerUpload(() => Response.json({ key: proofKey }, { status: 201 }));

			await tell({ proof: image() });

			const message = send.mock.calls[0]![0];
			const url = `https://cdn.wolfstar.rocks/${proofKey}`;
			expect(textOf(message)).toContain(`commands/moderation:moderationDmProofLink ${url}`);
			expect(message.components[0]!.components[1]).toMatchObject({
				type: ComponentType.MediaGallery,
				items: [{ media: { url }, spoiler: true }]
			});
			expect(message.files).toBeUndefined();
			expect(uploads()).toHaveLength(1);
			expect(uploads()[0]![1]).toMatchObject({
				method: 'POST',
				headers: { authorization: `Bearer ${'x'.repeat(32)}`, 'content-type': 'image/png' }
			});
		});

		test('GIVEN the CDN refuses the file THEN it goes with the message as before, and the token is not logged', async () => {
			answerUpload(() => new Response(null, { status: 503 }));

			await tell({ proof: image() });

			const message = send.mock.calls[0]![0];
			expect(message.files).toHaveLength(1);
			expect(textOf(message)).not.toContain('moderationDmProofLink');
			expect(JSON.stringify(vi.mocked(container.logger.warn).mock.calls)).not.toContain('x'.repeat(32));
		});

		test('GIVEN the CDN answers with a key that is not one of its own THEN the file goes with the message', async () => {
			answerUpload(() => Response.json({ key: '../secret.png' }, { status: 201 }));

			await tell({ proof: image() });

			expect(send.mock.calls[0]![0].files).toHaveLength(1);
			expect(container.logger.warn).toHaveBeenCalledWith('[MODERATION] The CDN returned an invalid proof key');
		});

		test('GIVEN the CDN cannot be reached THEN the file goes with the message', async () => {
			fetchMock.mockImplementation(async (url: URL | string) => {
				if (String(url).startsWith('https://cdn.wolfstar.rocks/')) throw new TypeError('fetch failed');
				return new Response(pngBytes);
			});

			await tell({ proof: image() });

			expect(send.mock.calls[0]![0].files).toHaveLength(1);
		});

		test('GIVEN another host to upload to THEN the file is posted there and the link keeps the public one', async () => {
			vi.stubEnv('CDN_UPLOAD_URL', 'https://worker.example.workers.dev');
			fetchMock.mockImplementation(async (url: URL | string) =>
				String(url) === 'https://worker.example.workers.dev/proofs'
					? Response.json({ key: proofKey }, { status: 201 })
					: new Response(pngBytes)
			);

			await tell({ proof: image() });

			expect(textOf(send.mock.calls[0]![0])).toContain(`https://cdn.wolfstar.rocks/${proofKey}`);
		});

		test('GIVEN an upload host that is not https THEN the token is not sent and the file goes with the message', async () => {
			vi.stubEnv('CDN_UPLOAD_URL', 'http://worker.example.workers.dev');

			await tell({ proof: image() });

			expect(uploads()).toHaveLength(0);
			expect(send.mock.calls[0]![0].files).toHaveLength(1);
			expect(container.logger.warn).toHaveBeenCalledWith(
				'[MODERATION] CDN_URL and CDN_UPLOAD_URL must be https links, so proofs are not uploaded'
			);
		});

		test('GIVEN bytes that are not those of the declared type THEN they are not uploaded', async () => {
			fetchMock.mockImplementation(async () => new Response(new TextEncoder().encode('<html><script>alert(1)</script></html>')));

			await tell({ proof: image() });

			expect(uploads()).toHaveLength(0);
			expect(send.mock.calls[0]![0].files).toHaveLength(1);
		});

		test('GIVEN an SVG, which can carry script, or a type the CDN does not store THEN it is not uploaded', async () => {
			await tell({ proof: image({ filename: 'drawing.svg', content_type: 'image/svg+xml' }) });
			await tell({ proof: image({ filename: 'picture.bmp', content_type: 'image/bmp' }) });

			expect(uploads()).toHaveLength(0);
			expect(send.mock.calls.every(([message]) => message.files?.length === 1)).toBe(true);
		});

		test('GIVEN no proof THEN nothing is uploaded', async () => {
			await tell({});

			expect(uploads()).toHaveLength(0);
		});
	});

	test('GIVEN a proof that cannot be read THEN the user is still told, without it', async () => {
		fetchMock.mockResolvedValue(new Response(null, { status: 404 }));

		await tell({ proof: image() });

		expect(send).toHaveBeenCalledOnce();
		const message = send.mock.calls[0]![0];
		expect(message.files).toBeUndefined();
		expect(textOf(message)).not.toContain('moderationDmProof');
	});

	test('GIVEN a file that is not an image or a video THEN it is not shown and not downloaded', async () => {
		await tell({ proof: image({ content_type: 'application/pdf' }) });

		expect(fetchMock).not.toHaveBeenCalled();
		expect(send.mock.calls[0]![0].files).toBeUndefined();
	});

	test('GIVEN the undo of a case THEN no proof is shown', async () => {
		await tell({ proof: image() }, true);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(send.mock.calls[0]![0].files).toBeUndefined();
	});

	test('GIVEN Discord refuses the message with the file THEN it is sent again without it', async () => {
		send.mockRejectedValueOnce(new DiscordAPIError({ code: 0, message: 'Request entity too large' }, 0, 413, 'POST', '', {}));

		await tell({ proof: image() });

		expect(send).toHaveBeenCalledTimes(2);
		expect(send.mock.calls[0]![0].files).toHaveLength(1);
		expect(send.mock.calls[1]![0].files).toBeUndefined();
		expect(container.logger.error).not.toHaveBeenCalled();
	});

	test('GIVEN a failure that may have delivered the message THEN it is not sent a second time', async () => {
		send.mockRejectedValueOnce(new Error('socket hang up'));

		await tell({ proof: image() });

		expect(send).toHaveBeenCalledOnce();
		expect(container.logger.error).toHaveBeenCalledOnce();
	});
});
