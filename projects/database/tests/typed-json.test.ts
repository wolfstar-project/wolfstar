import type { JsonValue } from '@prisma/orm-framework/contract/types';
import { TypedJsonDescriptor } from '../src/typed-json/codec.ts';

describe('typed JSON codec', () => {
	const codec = new TypedJsonDescriptor().factory({ tsType: 'PrismaJson.AppealAnswers' })({ name: 'answers' });
	const values: Array<JsonValue> = [
		{ label: String.raw`è "x" \ 😀`, nested: { list: [1, null, true] } },
		[],
		[{ id: 'q' }],
		'a text',
		'"quoted"',
		'123',
		'',
		0,
		false,
		null
	];

	test.each(values)('GIVEN %j THEN the text sent to the database is read back as it was', async (value) => {
		const wire = await codec.toWire(value, {});
		expect(typeof wire).toBe('string');
		expect(await codec.fromWire(wire, {})).toEqual(value);
	});

	test('GIVEN a document the driver already parsed THEN it is taken as it is', async () => {
		expect(await codec.fromWire({ a: [1] }, {})).toEqual({ a: [1] });
		expect(await codec.fromWire(null, {})).toBeNull();
	});

	test.each(values)('GIVEN %j THEN it survives the value a contract stores', (value) => {
		expect(codec.fromDataTypeValue(codec.toDataTypeValue(value))).toEqual(value);
	});
});
