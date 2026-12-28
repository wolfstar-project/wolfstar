/**
 * The values of a list column without the `null` ones.
 *
 * @remarks Nothing in the database keeps a `null` out of the lists the contract types as `BigInt?[]` or `String?[]`,
 * though nothing writes one: a row that has one is read without it.
 */
export function withoutNulls<Value>(values: ReadonlyArray<Value | null>): Array<Value> {
	return values.filter((value) => value !== null);
}
