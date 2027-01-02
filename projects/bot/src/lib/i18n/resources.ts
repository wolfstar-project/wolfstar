import type { Resource, ResourceLanguage } from 'i18next';

/**
 * Makes the translations of i18next from locale files a bundler read: `…/locales/en-US/commands/admin.json` is the
 * namespace `commands/admin` of `en-US`.
 *
 * @param sources - The files by their path. The sources may have the same namespace (the bot and the shared commands both
 * have `commands/shared`): their keys are merged, the later source wins.
 */
export function createResources(...sources: ReadonlyArray<Readonly<ResourceLanguage>>): Resource {
	const resources: Resource = {};
	for (const [path, content] of sources.flatMap((files) => Object.entries(files))) {
		const match = /\/locales\/([^/]+)\/(.+)\.json$/.exec(path);
		if (!match) {
			throw new Error(`'${path}' is not a locale file.`);
		}

		const [, language, namespace] = match;
		const namespaces = (resources[language] ??= {});
		namespaces[namespace] = Object.assign({}, namespaces[namespace], content);
	}

	return resources;
}
