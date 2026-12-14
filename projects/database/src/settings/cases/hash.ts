import { randomBytes } from 'node:crypto';

/**
 * What an ID of a case looks like: eight characters, a letter from `a` to `f` first, so it is never taken for the number of a case,
 * then hexadecimal. The column of the table makes the same ones when a row is written by something else than the bot.
 */
export const CaseHashPattern = /^[a-f][0-9a-f]{7}$/u;

/**
 * Whether a text is the ID of a case, in any case.
 * @param value The text to check.
 */
export function isCaseHash(value: string): boolean {
	return CaseHashPattern.test(value.toLowerCase());
}

/**
 * Makes the ID of a new case. It is random, and the table refuses one another case has: a write that fails on the unique
 * index {@linkcode CaseHashIndex} is tried again with another one.
 */
export function createCaseHash(): string {
	const bytes = randomBytes(4);
	// 6 letters for the first character and 7 hexadecimal for the rest, as the column's default makes them:
	let firstByte = bytes[0]!;
	while (firstByte >= 252) {
		firstByte = randomBytes(1)[0]!;
	}
	const first = String.fromCharCode(97 + (firstByte % 6));
	return `${first}${bytes.toString('hex').slice(1)}`;
}

/**
 * The name of the unique constraint of the IDs, which a clash is reported by.
 */
export const CaseHashIndex = 'ModerationAction_hash_key';

/**
 * Whether a write failed because another case has the ID it made, and writing again with another one would work.
 * Postgres reports it as `23505` on the index {@linkcode CaseHashIndex}, which the driver or the ORM may wrap, so the
 * error and what caused it are all read.
 * @param error What the write threw.
 */
export function isCaseHashClash(error: unknown): boolean {
	const seen = new Set<unknown>();
	for (
		let current = error;
		typeof current === 'object' && current !== null && !seen.has(current);
		current = (current as { cause?: unknown }).cause
	) {
		seen.add(current);
		const { code, constraint, message } = current as { code?: unknown; constraint?: unknown; message?: unknown };
		if (constraint === CaseHashIndex) return true;
		if (code === '23505' && typeof message === 'string' && message.includes(CaseHashIndex)) return true;
		if (typeof message === 'string' && message.includes(CaseHashIndex) && message.includes('duplicate key')) return true;
	}

	return false;
}
