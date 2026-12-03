import { sayGoodbye } from '#lib/guild-setup/goodbye';
import { container } from '@wolfstar/http-framework';
import type { Guild } from '@wolfstar/plugin-gateway';
import { DiscordAPIError } from '@discordjs/rest';
import { MessageFlags, RESTJSONErrorCodes } from 'discord-api-types/v10';

vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolfstar/plugin-i18next')>()),
	fetchT: vi.fn(async () => (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key))
}));

const GuildId = '268792781713965056';
const OwnerId = '268792781713965057';

function guild(overrides: Record<string, unknown> = {}) {
	return { id: GuildId, name: 'Wolves', ownerId: OwnerId, ...overrides } as unknown as Guild;
}

function cannotMessage() {
	return new DiscordAPIError(
		{ code: RESTJSONErrorCodes.CannotSendMessagesToThisUser, message: 'Cannot send messages to this user' },
		RESTJSONErrorCodes.CannotSendMessagesToThisUser,
		403,
		'POST',
		'',
		{}
	);
}

describe('saying goodbye to a server that removed the bot', () => {
	const claimed = new Set<string>();
	const createMessage = vi.fn();
	const createDM = vi.fn();
	let previous: { redis: unknown; gatewayClient: unknown };

	beforeAll(() => {
		previous = { redis: (container as any).redis, gatewayClient: (container as any).gatewayClient };
	});

	beforeEach(() => {
		claimed.clear();
		createMessage.mockReset().mockResolvedValue({ id: '1' });
		createDM.mockReset().mockResolvedValue({ id: 'dm' });
		Object.assign(container, {
			redis: { status: 'ready', set: async (key: string) => (claimed.has(key) ? null : (claimed.add(key), 'OK')) },
			gatewayClient: { api: { channels: { createMessage }, users: { createDM } } }
		});
	});

	afterAll(() => {
		Object.assign(container, previous);
	});

	test('GIVEN a server that removed the bot THEN the owner gets a goodbye with a button that asks for feedback', async () => {
		expect(await sayGoodbye(guild())).toBe(true);

		expect(createDM).toHaveBeenCalledWith(OwnerId);
		const [channel, body] = createMessage.mock.calls[0]!;
		expect(channel).toBe('dm');
		expect(body.flags & MessageFlags.IsComponentsV2).toBe(MessageFlags.IsComponentsV2);
		expect(JSON.stringify(body)).toContain('Wolves');
		expect(JSON.stringify(body)).toContain(`guildFeedback.${GuildId}.open`);
	});

	test('GIVEN two processes that see the same removal THEN the owner gets one goodbye', async () => {
		// The claims of a process outlive a test, so each test removes its own server:
		const removed = guild({ id: '268792781713965062' });
		await sayGoodbye(removed);
		expect(await sayGoodbye(removed)).toBe(false);
		expect(createMessage).toHaveBeenCalledTimes(1);
	});

	test('GIVEN an owner the bot can no longer write to THEN nothing is thrown and no goodbye was sent', async () => {
		createDM.mockRejectedValueOnce(cannotMessage());
		expect(await sayGoodbye(guild({ id: '268792781713965063' }))).toBe(false);
		expect(createMessage).not.toHaveBeenCalled();
	});
});
