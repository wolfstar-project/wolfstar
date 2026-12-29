/**
 * What the emitted `contract.d.ts` imports for the columns of {@link TypedJsonCodecId}. The type of a column is the one
 * its `typed.<Name>` stands for: this is only what a place that knows the codec and not the column reads.
 */
export type CodecTypes = {
	readonly 'typed/json@1': {
		readonly input: unknown;
		readonly output: unknown;
		readonly json: unknown;
		readonly traits: 'equality';
	};
};
