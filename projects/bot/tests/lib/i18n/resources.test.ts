import { createResources } from '#lib/i18n/resources';

describe('createResources', () => {
	test('GIVEN locale files THEN each is a namespace of its language', () => {
		expect(
			createResources({
				'./locales/en-US/globals.json': { default: 'Missing' },
				'./locales/en-US/commands/admin.json': { name: 'admin' },
				'../node_modules/shared/src/locales/it/globals.json': { default: 'Manca' }
			})
		).toEqual({
			'en-US': { globals: { default: 'Missing' }, 'commands/admin': { name: 'admin' } },
			it: { globals: { default: 'Manca' } }
		});
	});

	test('GIVEN the same namespace in two sources THEN their keys are merged and the later source wins', () => {
		const shared = { '../shared/locales/en-US/commands/shared.json': { info: 'Shared', invite: 'Invite' } };
		const bot = { './locales/en-US/commands/shared.json': { info: 'Bot', slash: 'Slash' } };

		expect(createResources(shared, bot)).toEqual({ 'en-US': { 'commands/shared': { info: 'Bot', invite: 'Invite', slash: 'Slash' } } });
		expect(shared['../shared/locales/en-US/commands/shared.json']).toEqual({ info: 'Shared', invite: 'Invite' });
	});

	test('GIVEN a file out of the locales THEN it throws', () => {
		expect(() => createResources({ './en-US.json': {} })).toThrow("'./en-US.json' is not a locale file.");
	});
});
