import { UserCommand } from '#root/commands/Tools/whois/user';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { MessageFlags } from 'discord-api-types/v10';

vi.mock('#lib/database', async (original) => ({
	...(await original<typeof import('#lib/database')>()),
	readSettings: async () => ({ timeFormat: 'ShortDateTime', ephemeralResponses: false })
}));

vi.mock('@wolfstar/plugin-i18next', async (original) => ({
	...(await original<typeof import('@wolfstar/plugin-i18next')>()),
	getSupportedUserLanguageT: () => (key: string) => key
}));

test('an explicit user followed by self recovers incomplete cached members before rendering', async () => {
	const id = '266624760782258186';
	const user = {
		id,
		username: 'Tester',
		discriminator: '0',
		createdTimestamp: 1500000000000,
		flags: { bitField: 0 },
		displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png'
	};
	const full = {
		id,
		joinedTimestamp: null,
		premiumSinceTimestamp: null,
		displayColor: 0,
		displayAvatarURL: user.displayAvatarURL,
		roles: { fetch: async () => [] },
		permissions: { bitField: 0n }
	};
	const partial = {
		id: null,
		get displayColor(): number {
			throw new Error('GuildMemberUserUnknown');
		}
	};
	const fetch = vi.fn().mockResolvedValueOnce(partial).mockResolvedValueOnce(full).mockResolvedValueOnce(partial).mockResolvedValueOnce(full);
	Object.assign(container, { gatewayClient: { users: { fetch: vi.fn(async () => user) }, members: { fetch }, user } });
	const update = vi.fn();
	const interaction = { guildId: '1', user, defer: async () => ({ update }) };
	const command = Object.create(UserCommand.prototype) as UserCommand;
	await command.chatInputRun(interaction as never, { user: { user } } as never);
	await command.chatInputRun(interaction as never, {});
	expect(update).toHaveBeenCalledTimes(2);
	expect(update.mock.calls[0][0].flags).toBe(MessageFlags.IsComponentsV2);
	expect(fetch).toHaveBeenNthCalledWith(2, '1', id, { force: true });
	expect(fetch).toHaveBeenNthCalledWith(4, '1', id, { force: true });
});

describe('the global profile banner', () => {
	const id = '266624760782258186';
	const user = {
		id,
		username: 'Tester',
		discriminator: '0',
		createdTimestamp: 1500000000000,
		flags: { bitField: 0 },
		displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
		bannerURL: () => 'https://cdn.discordapp.com/banners/1/banner.png'
	};

	async function run(fetchUser: ReturnType<typeof vi.fn>) {
		const unknownMember = new DiscordAPIError({ code: 10007, message: 'Unknown Member' }, 10007, 404, 'GET', '', {});
		const members = { fetch: vi.fn().mockRejectedValue(unknownMember) };
		Object.assign(container, { gatewayClient: { users: { fetch: fetchUser }, members, user }, logger: { debug: vi.fn() } });
		const update = vi.fn();
		const interaction = { guildId: '1', user, defer: async () => ({ update }) };
		await (Object.create(UserCommand.prototype) as UserCommand).chatInputRun(interaction as never, {});
		return JSON.stringify(update.mock.calls[0][0]);
	}

	test('GIVEN a user with a banner THEN it is the hero image of the profile', async () => {
		expect(await run(vi.fn(async () => user))).toContain('banner.png');
	});

	test('GIVEN a user with no badges THEN the avatar link follows the tag with no blank line', async () => {
		const sent = await run(vi.fn(async () => user));
		expect(sent).toContain('[Avatar');
		// A JSON string writes a line break as a backslash and an n:
		expect(sent).not.toContain('\\n\\n[Avatar');
	});

	test('GIVEN a name with link syntax THEN the heading shows it as text, not as a link the bot posts', async () => {
		const sent = await run(vi.fn(async () => ({ ...user, username: '[Free Nitro](https://phish.example)' })));
		// A JSON string writes a backslash as two:
		const bs = String.fromCharCode(92).repeat(2);
		expect(sent).toContain(`${bs}[Free Nitro${bs}](https${bs}://phish.example)`);
	});

	test('GIVEN the banner cannot be fetched THEN the profile is still sent, without it', async () => {
		const fetchUser = vi.fn().mockResolvedValueOnce(user).mockRejectedValueOnce(new Error('network'));
		const sent = await run(fetchUser);
		expect(sent).not.toContain('banner.png');
		expect(sent).toContain('Tester');
	});
});
