import { UserCommand } from '#root/commands/Tools/whois/user';
import { container } from '@wolfstar/http-framework';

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
	expect(fetch).toHaveBeenNthCalledWith(2, '1', id, { force: true });
	expect(fetch).toHaveBeenNthCalledWith(4, '1', id, { force: true });
});
