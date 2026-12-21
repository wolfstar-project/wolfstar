import { container } from '@wolfstar/http-framework';
import i18next from 'i18next';

/**
 * The share of the keys of `en-US` a language has to translate before the settings menu offers it: under it, a server
 * that picks the language reads the bot in English almost everywhere.
 */
export const MinimumLanguageCoverage = 0.1;

/**
 * The language every other one is measured against, the one the strings are written in.
 */
export const BaseLanguage = 'en-US';

/**
 * A value of a locale file: a text, a list of texts, or an object of more of them.
 */
export type TranslationNode = string | ReadonlyArray<TranslationNode> | TranslationTree;

/**
 * An object of a locale file, by key.
 */
export interface TranslationTree {
	readonly [key: string]: TranslationNode;
}

/**
 * The translations of a language, by namespace (`commands/report`), as i18next holds them.
 */
export type LanguageResources = TranslationTree;

/**
 * The suffixes i18next adds to the key of a plural. A language has the forms its grammar needs (`_few`, `_many`), so a
 * plural counts as one key, translated when any of its forms is.
 */
const PluralSuffix = /_(?:zero|one|two|few|many|other)$/;

/**
 * How much of the base language a language translates: the share of the keys of `base` that `target` has a text for.
 * A plural is one key, and an empty text is not a translation.
 *
 * @returns A number from 0 to 1; 1 when the base has no key.
 */
export function measureLanguageCoverage(base: LanguageResources, target: LanguageResources): number {
	const keys = collectTranslatedKeys(base);
	if (keys.size === 0) {
		return 1;
	}

	const translated = collectTranslatedKeys(target);
	let count = 0;
	for (const key of keys) {
		if (translated.has(key)) {
			count++;
		}
	}
	return count / keys.size;
}

/**
 * How much of `en-US` each language the bot loaded translates, read from i18next once: the translations do not change
 * while the process runs, but in development, where the watcher reloads them.
 */
export function getLanguageCoverages(): ReadonlyMap<string, number> {
	const languages = [...container.i18n.languages.keys()];
	if (cachedCoverages?.languages === languages.length) {
		return cachedCoverages.coverages;
	}

	const base = readLanguageResources(BaseLanguage);
	const coverages = new Map(languages.map((language) => [language, measureLanguageCoverage(base, readLanguageResources(language))]));
	cachedCoverages = { languages: languages.length, coverages };
	return coverages;
}

let cachedCoverages: { languages: number; coverages: ReadonlyMap<string, number> } | null = null;

function readLanguageResources(language: string): LanguageResources {
	return Object.fromEntries([...container.i18n.namespaces].map((namespace) => [namespace, i18next.getResourceBundle(language, namespace) ?? {}]));
}

/**
 * The keys of the texts of a language, as `namespace:path`, with the plural suffix taken off.
 */
function collectTranslatedKeys(resources: LanguageResources): Set<string> {
	const keys = new Set<string>();
	for (const [namespace, value] of Object.entries(resources)) {
		collectKeys(value, `${namespace}:`, keys);
	}
	return keys;
}

function collectKeys(value: TranslationNode | undefined, path: string, keys: Set<string>): void {
	if (typeof value === 'string') {
		if (value.trim() !== '') {
			keys.add(path.replace(PluralSuffix, ''));
		}
		return;
	}
	if (Array.isArray(value)) {
		if (value.length > 0) {
			keys.add(path);
		}
		return;
	}
	if (typeof value !== 'object' || value === null) {
		return;
	}

	const separator = path.endsWith(':') ? '' : '.';
	for (const [key, entry] of Object.entries(value)) {
		collectKeys(entry, `${path}${separator}${key}`, keys);
	}
}
