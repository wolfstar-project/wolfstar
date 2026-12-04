import { DiscordSnowflake } from '@sapphire/snowflake';
import { hasGuildSettings } from '#lib/database';
import { addSetupCommand } from '#lib/guild-setup/command';
import { offerGuildSetup } from '#lib/guild-setup/offer';
import { container } from '@wolfstar/http-framework';
import type { Guild } from '@wolfstar/plugin-gateway';
import { DiscordAPIError } from '@discordjs/rest';
import { AuditLogEvent, ChannelType, RESTJSONErrorCodes } from 'discord-api-types/v10';

vi.mock('#lib/database', () => ({ hasGuildSettings: vi.fn(async () => false) }));
vi.mock('#lib/guild-setup/command', () => ({ addSetupCommand: vi.fn(async () => '268792781713965061') }));
vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolfstar/plugin-i18next')>()),
	fetchT: vi.fn(async () => (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key))
}));

const GuildId = '268792781713965056';
const OwnerId = '268792781713965057';
const SystemChannel = '268792781713965058';
const TextChannel = '268792781713965059';
const InviterId = '268792781713965060';
const BotId = '266624760782258186';

function guild(overrides: Record<string, unknown> = {}) {
	return {
		id: GuildId,
		name: 'Wolves',
		ownerId: OwnerId,
		available: true,
		joinedTimestamp: Date.now(),
		systemChannelId: SystemChannel,
		...overrides
	} as unknown as Guild;
}

function botAdd(timestamp: number, targetId = BotId) {
	return { id: DiscordSnowflake.generate({ timestamp }).toString(), action_type: AuditLogEvent.BotAdd, target_id: targetId, user_id: InviterId };
}

function forbidden() {
	return new DiscordAPIError(
		{ code: RESTJSONErrorCodes.MissingAccess, message: 'Missing Access' },
		RESTJSONErrorCodes.MissingAccess,
		403,
		'POST',
		'',
		{}
	);
}

describe('offering the setup to a server the bot joined', () => {
	const offered = new Set<string>();
	const createMessage = vi.fn();
	const createDM = vi.fn();
	const getAuditLogs = vi.fn();
	let previous: { redis: unknown; gatewayClient: unknown };

	beforeAll(() => {
		previous = { redis: (container as any).redis, gatewayClient: (container as any).gatewayClient };
	});

	beforeEach(() => {
		offered.clear();
		createMessage.mockReset().mockResolvedValue({ id: '1' });
		createDM.mockReset().mockResolvedValue({ id: 'dm' });
		getAuditLogs.mockReset().mockResolvedValue({ audit_log_entries: [botAdd(Date.now())] });
		vi.stubEnv('CLIENT_ID', BotId);
		vi.mocked(hasGuildSettings).mockResolvedValue(false);
		vi.mocked(addSetupCommand).mockClear();
		Object.assign(container, {
			redis: { set: async (key: string) => (offered.has(key) ? null : (offered.add(key), 'OK')) },
			gatewayClient: {
				api: {
					guilds: { getChannels: async () => [{ id: TextChannel, type: ChannelType.GuildText, position: 0 }], getAuditLogs },
					channels: { createMessage },
					users: { createDM }
				}
			}
		});
	});

	afterAll(() => {
		Object.assign(container, previous);
		vi.unstubAllEnvs();
	});

	test('GIVEN a new server THEN the system channel gets the message with the button', async () => {
		expect(await offerGuildSetup(guild())).toBe(true);
		expect(createMessage.mock.calls[0]![0]).toBe(SystemChannel);
		expect(JSON.stringify(createMessage.mock.calls[0]![1])).toContain('guildSetup');
		expect(addSetupCommand).toHaveBeenCalledWith(GuildId);
	});

	test('GIVEN a server that has settings THEN nothing is posted', async () => {
		vi.mocked(hasGuildSettings).mockResolvedValue(true);
		expect(await offerGuildSetup(guild())).toBe(false);
		expect(createMessage).not.toHaveBeenCalled();
		expect(addSetupCommand).not.toHaveBeenCalled();
	});

	test('GIVEN a server the bot joined long ago (a reconnect) THEN nothing is posted', async () => {
		expect(await offerGuildSetup(guild({ joinedTimestamp: Date.now() - 60 * 60_000 }))).toBe(false);
		expect(createMessage).not.toHaveBeenCalled();
	});

	test('GIVEN a server that is not available THEN nothing is posted', async () => {
		expect(await offerGuildSetup(guild({ available: false }))).toBe(false);
	});

	test('GIVEN two processes that see the same join THEN the server gets one message', async () => {
		await offerGuildSetup(guild());
		expect(await offerGuildSetup(guild())).toBe(false);
		expect(createMessage).toHaveBeenCalledTimes(2);
		expect(createDM).toHaveBeenCalledTimes(1);
	});

	test('GIVEN a system channel the bot cannot write in THEN it tries a text channel', async () => {
		createMessage.mockRejectedValueOnce(forbidden());
		expect(await offerGuildSetup(guild())).toBe(true);
		expect(createMessage.mock.calls.map(([channel]) => channel)).toEqual([SystemChannel, TextChannel, 'dm']);
	});

	test('GIVEN a new server THEN who added the bot is thanked in a direct message that points to /setup', async () => {
		expect(await offerGuildSetup(guild())).toBe(true);
		expect(getAuditLogs).toHaveBeenCalledWith(GuildId, { action_type: AuditLogEvent.BotAdd, limit: 10 });
		expect(createDM).toHaveBeenCalledWith(InviterId);
		const [channel, body] = createMessage.mock.calls.at(-1)!;
		expect(channel).toBe('dm');
		// A direct message cannot open a command of a server, so the commands are written as code:
		expect(JSON.stringify(body)).toContain('`/setup`');
		expect(JSON.stringify(body)).not.toContain('</setup:');
		// The button leads to the message of the setup, which the bot posted in the system channel:
		expect(JSON.stringify(body)).toContain(`https://discord.com/channels/${GuildId}/${SystemChannel}/1`);
		expect(JSON.stringify(body)).toContain(`/guilds/${GuildId}/manage`);
	});

	test('GIVEN an audit log the bot cannot read THEN the owner is thanked', async () => {
		getAuditLogs.mockRejectedValueOnce(forbidden());
		expect(await offerGuildSetup(guild())).toBe(true);
		expect(createDM).toHaveBeenCalledWith(OwnerId);
	});

	test('GIVEN an audit log that names another bot THEN the owner is thanked', async () => {
		getAuditLogs.mockResolvedValueOnce({ audit_log_entries: [botAdd(Date.now(), '1')] });
		expect(await offerGuildSetup(guild())).toBe(true);
		expect(createDM).toHaveBeenCalledWith(OwnerId);
	});

	test('GIVEN an audit log Discord fails to answer THEN the owner is thanked', async () => {
		getAuditLogs.mockRejectedValueOnce(new Error('Service Unavailable'));
		expect(await offerGuildSetup(guild())).toBe(true);
		expect(createDM).toHaveBeenCalledWith(OwnerId);
	});

	test('GIVEN only the entry of an earlier invite THEN the owner is thanked, not who invited the bot before', async () => {
		getAuditLogs.mockResolvedValueOnce({ audit_log_entries: [botAdd(Date.now() - 60 * 60_000)] });
		expect(await offerGuildSetup(guild())).toBe(true);
		expect(createDM).toHaveBeenCalledWith(OwnerId);
	});

	test('GIVEN no channel the bot can write in THEN the direct message is still sent', async () => {
		createMessage.mockRejectedValueOnce(forbidden()).mockRejectedValueOnce(forbidden());
		expect(await offerGuildSetup(guild())).toBe(true);
		expect(createMessage.mock.calls.at(-1)![0]).toBe('dm');
		// With no message of the setup, the button leads to the server:
		expect(JSON.stringify(createMessage.mock.calls.at(-1)![1])).toContain(`"url":"https://discord.com/channels/${GuildId}"`);
	});

	test('GIVEN four channels the bot cannot write in before one it can THEN the fifth is tried', async () => {
		const channels = Array.from({ length: 6 }, (_, index) => ({ id: `${index + 1}`, type: ChannelType.GuildText, position: index }));
		(container as any).gatewayClient.api.guilds.getChannels = async () => channels;
		createMessage
			.mockRejectedValueOnce(forbidden())
			.mockRejectedValueOnce(forbidden())
			.mockRejectedValueOnce(forbidden())
			.mockRejectedValueOnce(forbidden())
			.mockRejectedValueOnce(forbidden());
		expect(await offerGuildSetup(guild({ systemChannelId: null }))).toBe(true);
		expect(createMessage.mock.calls.map(([channel]) => channel)).toEqual(['1', '2', '3', '4', '5', '6', 'dm']);
	});

	test('GIVEN no channel and an owner who takes no direct messages THEN no message was sent', async () => {
		createMessage.mockRejectedValueOnce(forbidden()).mockRejectedValueOnce(forbidden());
		createDM.mockRejectedValueOnce(
			new DiscordAPIError(
				{ code: RESTJSONErrorCodes.CannotSendMessagesToThisUser, message: 'Cannot send messages to this user' },
				RESTJSONErrorCodes.CannotSendMessagesToThisUser,
				403,
				'POST',
				'',
				{}
			)
		);
		expect(await offerGuildSetup(guild())).toBe(false);
	});
});
