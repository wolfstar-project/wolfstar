import { UserCommand as ChannelCommand } from '#root/commands/Tools/whois/channel';
import { UserCommand as RoleCommand } from '#root/commands/Tools/whois/role';
import { UserCommand as EmojiCommand } from '#root/commands/Tools/whois/emoji';
import { UserCommand as ServerCommand } from '#root/commands/Tools/whois/server';
import { container } from '@wolfstar/http-framework';
import { ComponentType, MessageFlags, PermissionFlagsBits } from 'discord-api-types/v10';

const { denial } = vi.hoisted(() => ({ denial: vi.fn(async (): Promise<string | null> => null) }));
vi.mock('#lib/database', async (original) => ({
	...(await original<typeof import('#lib/database')>()),
	readSettings: async () => ({ timeFormat: 'ShortDateTime', ephemeralResponses: false })
}));

vi.mock('#lib/structures/commands/permissions', async (original) => ({
	...(await original<typeof import('#lib/structures/commands/permissions')>()),
	getCommandPermissionDenial: denial
}));
vi.mock('@wolfstar/plugin-i18next', async (original) => ({
	...(await original<typeof import('@wolfstar/plugin-i18next')>()),
	getSupportedUserLanguageT: () => (key: string, options?: unknown) => `${key} ${JSON.stringify(options)}`
}));

const id = '266624760782258186';
const reply = vi.fn();
const update = vi.fn();
const interaction = { guildId: id, user: { id }, channel: { id }, member: { roles: [] }, reply, defer: async () => ({ update }) };
beforeEach(() => {
	vi.clearAllMocks();
	denial.mockResolvedValue(null);
});
const command = <T extends object>(type: { prototype: T }): T => Object.create(type.prototype) as T;

test('channel is a private V2 profile, but an inaccessible channel is never fetched', async () => {
	const fetch = vi.fn(async () => ({ id, guildId: id, name: 'test', type: 0, topic: 'Topic' }));
	Object.assign(container, { gatewayClient: { channels: { fetch } } });
	await command(ChannelCommand).chatInputRun(interaction as never, {});
	expect(reply.mock.calls[0][0].flags).toBe(MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
	expect(JSON.stringify(reply.mock.calls[0])).toContain('Topic');
	reply.mockClear();
	fetch.mockClear();
	await command(ChannelCommand).chatInputRun(interaction as never, { channel: { id, permissions: '0' } } as never);
	expect(fetch).not.toHaveBeenCalled();
	expect(JSON.stringify(reply.mock.calls[0])).toContain('whoisChannelNoAccess');
});

test('a cross-guild channel does not expose its topic', async () => {
	Object.assign(container, {
		gatewayClient: { channels: { fetch: async () => ({ id, guildId: 'other', name: 'secret', topic: 'do not show' }) } }
	});
	await command(ChannelCommand).chatInputRun(interaction as never, {});
	expect(JSON.stringify(reply.mock.calls[0])).toContain('whoisChannelUnknown');
	expect(JSON.stringify(reply.mock.calls[0])).not.toContain('do not show');
});

test('role keeps moderator denial and then renders a public role with all-permissions summary', async () => {
	denial.mockResolvedValueOnce('denied');
	const role = {
		id,
		name: 'Admin',
		color: 123,
		permissions: String(PermissionFlagsBits.Administrator),
		hoist: true,
		mentionable: false,
		position: 2
	};
	await command(RoleCommand).chatInputRun(interaction as never, { role } as never);
	expect(JSON.stringify(reply.mock.calls[0])).toContain('denied');
	await command(RoleCommand).chatInputRun(interaction as never, { role } as never);
	const result = reply.mock.calls[1][0];
	expect(result.flags).toBe(MessageFlags.IsComponentsV2);
	expect(JSON.stringify(result)).toContain('roleInfoAll');
	expect(result.components[0].accent_color).toBe(123);
});

test('a Unicode emoji with a variation selector is public and keeps every code point', async () => {
	await command(EmojiCommand).chatInputRun(interaction as never, { emoji: '❤️' });
	expect(reply.mock.calls[0][0].flags).toBe(MessageFlags.IsComponentsV2);
	expect(JSON.stringify(reply.mock.calls[0])).toContain('U+2764 U+FE0F');
});

test('a local animated emoji keeps its GIF and known author', async () => {
	Object.assign(container, {
		rest: { cdn: { emoji: (emojiId: string, cdn: { extension: string }) => `https://cdn.discordapp.com/emojis/${emojiId}.${cdn.extension}` } },
		gatewayClient: {
			guilds: {
				fetch: async () => ({
					emojis: { fetch: async () => ({ name: 'party', animated: true, author: { id }, roleIds: [], managed: false, available: true }) }
				})
			}
		}
	});
	await command(EmojiCommand).chatInputRun(interaction as never, { emoji: `<a:party:${id}>` });
	const result = reply.mock.calls[0][0];
	expect(result.flags).toBe(MessageFlags.IsComponentsV2);
	expect(JSON.stringify(result)).toContain('.gif');
	expect(JSON.stringify(result)).toContain('whoisEmojiAddedBy');
});

test('server includes media with no paginator or other interactive control', async () => {
	const guild = {
		id,
		name: 'Server',
		ownerId: id,
		memberCount: 2,
		createdTimestamp: 1500000000000,
		verificationLevel: 0,
		icon: 'icon',
		banner: 'banner',
		iconURL: () => 'https://example.com/icon.png',
		bannerURL: () => 'https://example.com/banner.png',
		channels: { fetch: async () => [] }
	};
	Object.assign(container, {
		gatewayClient: {
			guilds: { fetch: async () => guild },
			members: { fetch: async () => ({ displayColor: 1, roles: { color: null } }) },
			users: { fetch: async () => ({ id, username: 'Owner', discriminator: '0' }) },
			roles: { fetchAll: async () => [] }
		}
	});
	await command(ServerCommand).chatInputRun(interaction as never);
	const result = update.mock.calls[0][0];
	expect(result.flags).toBe(MessageFlags.IsComponentsV2);
	expect(result.components[0].type).toBe(ComponentType.Container);
	expect(JSON.stringify(result)).toContain('banner.png');
	expect(JSON.stringify(result)).not.toContain('custom_id');
});

test('an emoji of another server with a normal name is shown from what was written', async () => {
	Object.assign(container, {
		rest: { cdn: { emoji: (emojiId: string, cdn: { extension: string }) => `https://cdn.discordapp.com/emojis/${emojiId}.${cdn.extension}` } },
		gatewayClient: { guilds: { fetch: async () => ({ emojis: { fetch: async () => null } }) } }
	});
	await command(EmojiCommand).chatInputRun(interaction as never, { emoji: `<:party_2:${id}>` });
	const result = reply.mock.calls[0][0];
	expect(result.flags).toBe(MessageFlags.IsComponentsV2);
	expect(JSON.stringify(result)).toContain(':party_2:');
	expect(JSON.stringify(result)).not.toContain('whoisEmojiUnknown');
});

test('an emoji of another server with a backtick in its name is refused, not shown in a public message', async () => {
	Object.assign(container, { gatewayClient: { guilds: { fetch: async () => ({ emojis: { fetch: async () => null } }) } } });
	await command(EmojiCommand).chatInputRun(interaction as never, { emoji: `<:x\`**bold**\`:${id}>` });
	const sent = JSON.stringify(reply.mock.calls[0]);
	expect(sent).toContain('whoisEmojiUnknown');
	expect(sent).not.toContain('**bold**');
});

describe('a name with link syntax is shown as text in a public profile', () => {
	const link = '[Claim your nitro](https://phish.example)';
	// A JSON string writes a backslash as two:
	const escaped = `${String.fromCharCode(92).repeat(2)}[Claim your nitro${String.fromCharCode(92).repeat(2)}](https${String.fromCharCode(92).repeat(2)}://phish.example)`;

	test('GIVEN a role', async () => {
		const role = { id, name: link, color: 1, permissions: '0', hoist: false, mentionable: false, position: 1 };
		await command(RoleCommand).chatInputRun(interaction as never, { role } as never);
		expect(JSON.stringify(reply.mock.calls[0])).toContain(escaped);
	});

	test('GIVEN a server', async () => {
		const guild = {
			id,
			name: link,
			ownerId: id,
			memberCount: 2,
			createdTimestamp: 1500000000000,
			verificationLevel: 0,
			iconURL: () => null,
			bannerURL: () => null,
			channels: { fetch: async () => [] }
		};
		Object.assign(container, {
			gatewayClient: {
				guilds: { fetch: async () => guild },
				members: { fetch: async () => ({ roles: { color: null } }) },
				users: { fetch: async () => ({ id, username: link, discriminator: '0' }) },
				roles: { fetchAll: async () => [] }
			}
		});
		await command(ServerCommand).chatInputRun(interaction as never);
		const sent = JSON.stringify(update.mock.calls[0][0]);
		expect(sent).toContain(escaped);
		// The tag of the owner goes through the mocked translation, which writes it as JSON inside JSON: each backslash is four.
		const backslashes = String.fromCharCode(92).repeat(4);
		expect(sent).toContain(`${backslashes}[Claim your nitro${backslashes}](https${backslashes}://phish.example)`);
	});

	test('GIVEN a channel and its topic', async () => {
		Object.assign(container, { gatewayClient: { channels: { fetch: async () => ({ id, guildId: id, name: link, type: 0, topic: link }) } } });
		await command(ChannelCommand).chatInputRun(interaction as never, {});
		expect(JSON.stringify(reply.mock.calls[0]).split(escaped)).toHaveLength(3);
	});
});
