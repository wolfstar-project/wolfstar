import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PermissionsBitsList } from 'wolfstar-shared';

describe('permissions locale', () => {
	test('GIVEN every permission flag of Discord THEN en-US has a name for it', async () => {
		const source = await readFile(join(import.meta.dirname, '../../src/locales/en-US/permissions.json'), 'utf8');
		const names = JSON.parse(source) as Record<string, string>;

		// A flag with no key is written as `globals:default`, the fallback of i18next, in `/whois role` and `/roles browse`.
		const missing = PermissionsBitsList.map(([name]) => name).filter((name) => typeof names[name] !== 'string' || names[name] === '');
		expect(missing).toEqual([]);
	});
});
