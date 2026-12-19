import { getCommandSize } from '../../scripts/lib/commandSize.ts';

describe('the size of a command', () => {
	test('GIVEN a command with options and choices THEN their names, descriptions and values add up', () => {
		const command = {
			name: 'blep',
			description: 'Send a photo',
			options: [{ name: 'animal', description: 'The animal', choices: [{ name: 'Dog', value: 'animal_dog' }] }]
		};

		expect(getCommandSize(command)).toBe(4 + 12 + 6 + 10 + 3 + 10);
	});

	test('GIVEN localizations THEN each field counts its longest text only, the default one included', () => {
		const command = {
			name: 'prune',
			name_localizations: { it: 'elimina', fr: 'purger' },
			description: 'Deletes many messages',
			description_localizations: { it: 'Elimina', 'es-419': null }
		};

		expect(getCommandSize(command)).toBe(7 + 21);
	});

	test('GIVEN a numeric value THEN its digits count', () => {
		expect(getCommandSize({ name: 'n', value: 1500 })).toBe(1 + 4);
	});
});
