/**
 * The most characters Discord takes for a slash command: the names, the descriptions and the values of the command, of
 * its options (its subcommands and groups included) and of their choices, together. A bigger command is refused with
 * `APPLICATION_COMMAND_TOO_LARGE` when the bot registers it, and Discord keeps the version it had.
 */
export const MaximumCommandSize = 8000;

/**
 * The part of a command, of an option or of a choice that counts towards its size.
 */
export interface SizedPart {
	name?: string;
	name_localizations?: Readonly<Record<string, string | null>> | null;
	description?: string;
	description_localizations?: Readonly<Record<string, string | null>> | null;
	value?: string | number;
	options?: ReadonlyArray<SizedPart>;
	choices?: ReadonlyArray<SizedPart>;
}

/**
 * The length Discord counts for a field: the longest of its value and of its localizations.
 */
function getFieldSize(value: string | undefined, localizations: SizedPart['name_localizations']): number {
	const lengths = Object.values(localizations ?? {}).map((localized) => localized?.length ?? 0);
	return Math.max(value?.length ?? 0, ...lengths);
}

/**
 * The size Discord gives a command, as it counts it against {@linkcode MaximumCommandSize}: for each name, description
 * and value, only the longest of its localizations (the default one included) counts.
 *
 * @param part - The command as it is registered, or one of its options or choices.
 * @returns The number of characters.
 */
export function getCommandSize(part: SizedPart): number {
	let size = getFieldSize(part.name, part.name_localizations) + getFieldSize(part.description, part.description_localizations);
	if (part.value !== undefined) {
		size += String(part.value).length;
	}
	for (const child of [...(part.options ?? []), ...(part.choices ?? [])]) {
		size += getCommandSize(child);
	}
	return size;
}
