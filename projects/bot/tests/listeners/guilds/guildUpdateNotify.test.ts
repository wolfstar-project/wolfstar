import { readSettings } from '#lib/database';
import { UserListener } from '#root/listeners/guilds/guildUpdateNotify';
import { getLogger } from '#utils/functions';
import { container } from '@wolfstar/http-framework';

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

interface LogMessage {
	data?: { description?: string };
	components: { type: number; components: { type: number; content?: string; items?: unknown[] }[] }[];
}

function textOf(message: LogMessage | null): string {
	return (message?.components[0]?.components ?? []).map((component) => component.content ?? '').join('\n');
}

function createGuild(overrides: Record<string, unknown> = {}) {
	return {
		id: '254360814063058944',
		name: 'Wolfstar HQ',
		icon: null,
		banner: null,
		splash: null,
		discoverySplash: null,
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

async function render(
	previous: ReturnType<typeof createGuild>,
	next: ReturnType<typeof createGuild>,
	componentsLayout = true,
	eligible = true
): Promise<LogMessage | null> {
	container.experiments = { isEligible: () => eligible } as never;
	let message: LogMessage | null = null;
	vi.mocked(readSettings).mockResolvedValue({ logsServerUpdate: '1', logsComponentsLayout: componentsLayout } as never);
	vi.mocked(getLogger).mockResolvedValue({
		send: async ({ makeMessage }: { makeMessage: () => Promise<LogMessage | null> }) => {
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
		const log = await render(createGuild({ description: 'Hello' }), createGuild({ description: '' }));
		expect(textOf(log)).toContain('serverUpdateDescriptionRemoved');
	});

	test('GIVEN a new icon THEN the log is made of components and shows the new icon', async () => {
		const log = await render(createGuild({ icon: 'old' }), createGuild({ icon: 'new', iconURL: () => 'https://cdn.example/icons/new.png' }));
		expect(textOf(log)).toContain('serverUpdateIcon');
		const gallery = log?.components[0]?.components.find((component) => component.type === 12);
		expect(gallery?.items).toEqual([{ media: { url: 'https://cdn.example/icons/new.png' } }]);
	});

	test('GIVEN two equal feature lists in different arrays THEN nothing is logged', async () => {
		expect(await render(createGuild({ features: ['COMMUNITY'] }), createGuild({ features: ['COMMUNITY'] }))).toBeNull();
	});

	test('GIVEN the components layout is off THEN the log is still the embed', async () => {
		const log = await render(createGuild({ description: 'Hello' }), createGuild({ description: 'Bye' }), false);
		expect(log?.data?.description).toContain('serverUpdateDescription');
		expect(log?.components).toBeUndefined();
	});

	test('GIVEN the layout turned on and the experiment off for the server THEN the log is still the embed', async () => {
		const log = await render(createGuild({ description: 'Hello' }), createGuild({ description: 'Bye' }), true, false);
		expect(log?.data?.description).toContain('serverUpdateDescription');
		expect(log?.components).toBeUndefined();
	});

	test('GIVEN a server named with a link THEN the name is in a code span it cannot leave', async () => {
		const name = '`[phish](https://example.com)';
		const log = await render(createGuild({ name, icon: 'old' }), createGuild({ name, icon: 'new' }));
		expect(textOf(log)).toContain('"name":"\u02CB[phish](https://example.com)"');
	});

	test('GIVEN a description with a backtick and a link THEN it cannot leave the code span', async () => {
		const log = await render(createGuild({ description: 'old' }), createGuild({ description: 'x` [phish](https://example.com)' }));
		expect(textOf(log)).not.toContain('x`');
	});
});
