import { formatAntiNukePolicy } from '#lib/moderation/antinuke/commands';
import type { Translator } from '#lib/structures/commands/utils';
import { loadApplicationEmojis } from '#utils/emojis';
import { container } from '@wolfstar/http-framework';
import type { AntiNukePolicy } from 'wolfstar-database';

describe('formatAntiNukePolicy', () => {
	// The tests have no client, so a fake REST answers with the emojis of the application.
	const rest = { get: async (_route: string): Promise<unknown> => ({ items: [] }) };
	let originalRest: unknown;
	let originalLogger: unknown;

	// The category is what the line is about; the translation hands it back, and its own key otherwise.
	const t = ((key: string, options?: { category?: string }) => options?.category ?? key) as unknown as Translator;
	const policy: AntiNukePolicy = { category: 'Roles', enabled: true, threshold: 3, window: 10, punishment: 'Ban', duration: null };

	beforeAll(() => {
		originalRest = (container as any).rest;
		originalLogger = container.logger;
		(container as any).rest = rest;
		(container as any).logger = { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() };
	});

	afterAll(async () => {
		rest.get = async () => ({ items: [] });
		await loadApplicationEmojis('1');
		(container as any).rest = originalRest;
		(container as any).logger = originalLogger;
	});

	test('GIVEN the application emojis loaded after the module THEN the category shows the emoji of the application', async () => {
		rest.get = async () => ({ items: [{ id: '444', name: 'anti_nuke_roles', animated: false }] });
		await loadApplicationEmojis('1');

		expect(formatAntiNukePolicy(t, policy)).toBe('<:anti_nuke_roles:444> events/anti-nuke:categoryRoles');
	});

	test('GIVEN an application without the emoji THEN the category shows its fallback', async () => {
		rest.get = async () => ({ items: [] });
		await loadApplicationEmojis('1');

		expect(formatAntiNukePolicy(t, policy)).toBe('🎭 events/anti-nuke:categoryRoles');
	});
});
