import { readVersions, readVersion, VERSION_FILES, writeVersion } from '../../../../scripts/lib/version.ts';
import type { VersionFile } from '../../../../scripts/lib/version.ts';

const root = new URL('../../../../', import.meta.url);

describe('the version of the bot', () => {
	it('is the same in every file that carries it', async () => {
		const versions = await readVersions(root);
		const numbers = new Set(Object.values(versions));

		expect(numbers.has(null)).toBe(false);
		expect(numbers.size, `Run pnpm version:set <version>: ${JSON.stringify(versions)}`).toBe(1);
	});

	it.each(Object.keys(VERSION_FILES) as Array<VersionFile>)('rewrites only the number in %s', (file) => {
		const content =
			file === 'envSchema' || file === 'envDevelopment'
				? 'A=1\nCLIENT_VERSION="7.0.0 [Testa Edition]"\nB=2\n'
				: '{\n\t"name": "x",\n\t"version": "7.0.0",\n\t"private": true\n}\n';

		const written = writeVersion(file, content, '7.2.0');

		expect(readVersion(file, written)).toBe('7.2.0');
		expect(written).toBe(content.replace('7.0.0', '7.2.0'));
	});

	it('keeps the -dev suffix and the edition', () => {
		const written = writeVersion('envDevelopment', 'CLIENT_VERSION="7.0.0-dev [Testa Edition]"\n', '7.2.0');

		expect(written).toBe('CLIENT_VERSION="7.2.0-dev [Testa Edition]"\n');
	});

	it('refuses something that is not a version', () => {
		expect(() => writeVersion('rootPackage', '{\n\t"version": "7.0.0",\n}', 'v7.2')).toThrow(/not a version/);
	});
});
