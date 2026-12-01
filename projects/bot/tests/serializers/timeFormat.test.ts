import { getConfigurableKeys, SerializerStore, type Serializer } from '#lib/database';
import { UserSerializer } from '#root/serializers/timeFormat';
import { container } from '@wolfstar/http-framework';
import { getDefaultGuildSettings } from 'wolfstar-database';

// Echoes the key and its options, the translations are not what is tested here:
const t = (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key);

describe('timeFormat serializer', () => {
	let serializer: UserSerializer;
	let context: Serializer.UpdateContext;

	beforeAll(async () => {
		container.stores.register(new SerializerStore());
		await container.stores.loadPiece({ store: 'serializers', name: 'timeFormat', piece: UserSerializer });
		// The pieces registered by hand are constructed when the store loads:
		await container.stores.get('serializers').loadAll();

		serializer = container.stores.get('serializers').get('timeFormat') as UserSerializer;
		context = {
			entry: getConfigurableKeys().get('timeFormat')!,
			entity: { ...getDefaultGuildSettings(), id: '254360814063058944' },
			guild: { id: '254360814063058944' },
			t
		} as unknown as Serializer.UpdateContext;
	});

	test('GIVEN the key THEN it writes the short date and time unless the server chooses otherwise', () => {
		const key = getConfigurableKeys().get('timeFormat')!;

		expect(key.name).toBe('time-format');
		expect(key.default).toBe('ShortDateTime');
		expect(getDefaultGuildSettings().timeFormat).toBe('ShortDateTime');
	});

	test('GIVEN a format written in any case THEN it is the stored one', () => {
		expect(serializer.parse(' longdatetime ', context).unwrap()).toBe('LongDateTime');
		expect(serializer.parse('SHORTTIME', context).unwrap()).toBe('ShortTime');
	});

	test('GIVEN something else THEN it is refused with the formats it could be', () => {
		const result = serializer.parse('RelativeTime', context);

		expect(result.isErr()).toBe(true);
		expect(result.unwrapErr().message).toContain('serializers:invalidTimeFormat');
		expect(result.unwrapErr().message).toContain('"possibles":["ShortDateTime","LongDateTime","ShortDate","LongDate","ShortTime","LongTime"]');
	});

	test('GIVEN a stored value THEN only a format is valid', () => {
		expect(serializer.isValid('LongDate')).toBe(true);
		expect(serializer.isValid('ShortDateTime')).toBe(true);
		expect(serializer.isValid('longdate' as never)).toBe(false);
		expect(serializer.isValid(1 as never)).toBe(false);
	});

	test('GIVEN a format THEN it is displayed translated', () => {
		expect(serializer.stringify('LongTime', context)).toBe('serializers:timeFormatLongTime');
	});
});
