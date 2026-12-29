import { readFile, writeFile } from 'node:fs/promises';

/** The files that carry the bot's version, relative to the repository root. */
export const VERSION_FILES = {
	rootPackage: 'package.json',
	botPackage: 'projects/bot/package.json',
	envSchema: 'projects/bot/src/.env.schema',
	envDevelopment: 'projects/bot/src/.env.development'
} as const;

export type VersionFile = keyof typeof VERSION_FILES;

const SEMVER = /^\d+\.\d+\.\d+$/;

// `CLIENT_VERSION="7.0.0 [Testa Edition]"` and `CLIENT_VERSION="7.0.0-dev [Testa Edition]"`: the number, then what follows it.
const CLIENT_VERSION_LINE = /^(CLIENT_VERSION=")(\d+\.\d+\.\d+)([^"]*")$/m;
const PACKAGE_VERSION_LINE = /^(\t"version": ")(\d+\.\d+\.\d+)(",)$/m;

export function isVersion(value: string): boolean {
	return SEMVER.test(value);
}

function pattern(file: VersionFile): RegExp {
	return file === 'envSchema' || file === 'envDevelopment' ? CLIENT_VERSION_LINE : PACKAGE_VERSION_LINE;
}

/** Reads the version number a file carries, or `null` when it has no line for it. */
export function readVersion(file: VersionFile, content: string): string | null {
	return pattern(file).exec(content)?.[2] ?? null;
}

/** Writes the version number into a file's content, leaving the rest of it as it was. */
export function writeVersion(file: VersionFile, content: string, version: string): string {
	if (!isVersion(version)) {
		throw new Error(`"${version}" is not a version like 7.2.0`);
	}
	const regex = pattern(file);
	if (!regex.test(content)) {
		throw new Error(`${VERSION_FILES[file]} has no version line to change`);
	}
	return content.replace(regex, `$1${version}$3`);
}

/** Reads the version of every file that carries it, from the repository at `root`. */
export async function readVersions(root: URL): Promise<Record<VersionFile, string | null>> {
	const entries = await Promise.all(
		(Object.keys(VERSION_FILES) as Array<VersionFile>).map(async (file) => {
			const content = await readFile(new URL(VERSION_FILES[file], root), 'utf8');
			return [file, readVersion(file, content)] as const;
		})
	);
	return Object.fromEntries(entries) as Record<VersionFile, string | null>;
}

/** Puts `version` into every file that carries it. */
export async function applyVersion(root: URL, version: string): Promise<void> {
	for (const file of Object.keys(VERSION_FILES) as Array<VersionFile>) {
		const url = new URL(VERSION_FILES[file], root);
		await writeFile(url, writeVersion(file, await readFile(url, 'utf8'), version));
	}
}
