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
		fetchMock.mockImplementation(async () => new Response(new Uint8Array([1, 2, 3])));
		send.mockResolvedValue(undefined);
		Object.assign(container, { logger: { error: vi.fn(), debug: vi.fn() } });
		action = new ModerationActionBan();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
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
		expect(message.files).toEqual([{ name: 'proof.png', data: Buffer.from([1, 2, 3]), contentType: 'image/png' }]);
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
