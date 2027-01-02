import { parseInternationalizationOptions } from '#lib/i18n/options';
import { createTranslator } from '#lib/structures/commands/utils';
import type { TranslationKey } from '#lib/structures/commands/utils';
import { InternationalizationHandler } from '@wolfstar/plugin-i18next';
import type { LocaleString } from 'discord-api-types/v10';

describe('parseInternationalizationOptions', () => {
	const handler = new InternationalizationHandler(parseInternationalizationOptions());

	beforeAll(async () => {
		await handler.init();
	});

	function translate(language: LocaleString, key: TranslationKey, options?: { missing: Array<string> }) {
		return createTranslator(handler.getT(language))(key, options);
	}

	describe('the permissions formatter', () => {
		test.each<[TranslationKey, string]>([
			['preconditions:clientPermissions', "I don't have sufficient permissions! I'm missing: "],
			['preconditions:userPermissions', "You don't have sufficient permissions! You're missing: "]
		])('GIVEN one missing permission THEN %s names it', (key, start) => {
			expect(translate('en-US', key, { missing: ['ManageChannels'] })).toBe(`${start}Manage Channels`);
		});

		test('GIVEN several missing permissions THEN it names each of them', () => {
			expect(translate('en-US', 'preconditions:clientPermissions', { missing: ['ManageMessages', 'ReadMessageHistory'] })).toBe(
				"I don't have sufficient permissions! I'm missing: Manage Messages and Read Message History"
			);
		});

		test('GIVEN another language THEN the names and the list are in it', () => {
			const names = (['ManageMessages', 'ReadMessageHistory'] as const).map((name) => translate('it', `permissions:${name}`));
			expect(names).not.toContain('Manage Messages');
			expect(translate('it', 'preconditions:clientPermissions', { missing: ['ManageMessages', 'ReadMessageHistory'] })).toBe(
				`Non ho permessi sufficienti! Mi mancano: ${names.join(' e ')}`
			);
		});

		test('GIVEN a single permission that is no list THEN it is still named', () => {
			expect(translate('en-US', 'commands/help:/slowmode.reminder')).toBe('This needs **Manage Channels**.');
		});
	});
});
