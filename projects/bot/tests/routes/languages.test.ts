import { getLanguageCoverages } from '#lib/i18n/coverage';
import { UserRoute as LanguagesRoute } from '#root/routes/languages.get';
import { container } from '@wolfstar/http-framework';

// The rate limit is the one of every route, the route is what is tested here:
vi.mock('#lib/api/utils', async (original) => ({
	...(await original<object>()),
	ratelimit: () => () => undefined
}));

vi.mock('#lib/i18n/coverage', async (original) => ({
	...(await original<object>()),
	getLanguageCoverages: vi.fn()
}));

describe('GET /languages', () => {
	const original = container.i18n;

	afterAll(() => {
		container.i18n = original;
	});

	test('GIVEN languages translated more and less than the minimum THEN only the ones above it are listed', () => {
		container.i18n = { languages: new Map([['it'], ['en-US'], ['ja'], ['de'], ['es-419']].map(([code]) => [code, {}])) } as never;
		vi.mocked(getLanguageCoverages).mockReturnValue(
			new Map([
				['en-US', 1],
				['it', 0.77],
				['es-419', 0.14],
				// Exactly the minimum is not more than it:
				['de', 0.1],
				['ja', 0]
			])
		);
		let body: unknown;
		const response = { json: (value: unknown) => (body = value) };

		LanguagesRoute.prototype.run.call({}, {} as never, response as never);

		expect(body).toEqual(['en-US', 'es-419', 'it']);
	});
});
