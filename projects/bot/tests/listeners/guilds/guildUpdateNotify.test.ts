import { readSettings } from '#lib/database';
import { UserListener } from '#root/listeners/guilds/guildUpdateNotify';
import { getLogger } from '#utils/functions';
import type { EmbedBuilder } from '@discordjs/builders';

vi.mock('#lib/database', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/database')>()),
	readSettings: vi.fn()
}));

vi.mock('#utils/functions', async (importOriginal) => ({
	...(await importOriginal<typeof import('#utils/functions')>()),
	getLogger: vi.fn()
}));

vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolfstar/plugin-i18next')>()),
	fetchT: vi.fn(async () => (key: string, options?: Record<string, unknown>) => `${key} ${JSON.stringify(options ?? {})}`)
}));

function createGuild(overrides: Record<string, unknown> = {}) {
	return {
		id: '254360814063058944',
		name: 'Wolfstar HQ',
		iconURL: () => null,
		bannerURL: () => null,
		discoverySplashURL: () => null,
		splashURL: () => null,
		features: [],
		systemChannelFlags: { bitField: 0n },
		description: null,
		vanityURLCode: null,
		...overrides
	};
}

async function render(previous: ReturnType<typeof createGuild>, next: ReturnType<typeof createGuild>): Promise<EmbedBuilder | null> {
	let message: EmbedBuilder | null = null;
	vi.mocked(readSettings).mockResolvedValue({ logsServerUpdate: '1' } as never);
	vi.mocked(getLogger).mockResolvedValue({
		send: async ({ makeMessage }: { makeMessage: () => Promise<EmbedBuilder | null> }) => {
			message = await makeMessage();
		}
	} as never);

	const listener = new UserListener(
		{ name: 'guildUpdate', path: '/listeners/guilds/guildUpdateNotify.ts', root: '/', store: { name: 'listeners' } } as never,
		{} as never
	);
	await listener.run(previous as never, next as never);
	return message;
}

describe('guildUpdateNotify', () => {
	test('GIVEN a description that goes from null to an empty string THEN nothing is logged', async () => {
		expect(await render(createGuild({ description: null }), createGuild({ description: '' }))).toBeNull();
	});

	test('GIVEN a vanity code that goes from null to an empty string THEN nothing is logged', async () => {
		expect(await render(createGuild({ vanityURLCode: null }), createGuild({ vanityURLCode: '' }))).toBeNull();
	});

	test('GIVEN a description that is cleared to an empty string THEN it is logged as removed, not as an empty value', async () => {
		const embed = await render(createGuild({ description: 'Hello' }), createGuild({ description: '' }));
		expect(embed?.data.description).toContain('serverUpdateDescriptionRemoved');
	});

	test('GIVEN two equal feature lists in different arrays THEN nothing is logged', async () => {
		expect(await render(createGuild({ features: ['COMMUNITY'] }), createGuild({ features: ['COMMUNITY'] }))).toBeNull();
	});
});
