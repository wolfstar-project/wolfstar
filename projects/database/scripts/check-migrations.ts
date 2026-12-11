import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/**
 * One migration of the graph: the contract state it starts from (`null` for the baseline) and the state it reaches.
 */
export interface MigrationEdge {
	name: string;
	from: string | null;
	to: string;
}

export type MigrationGraphProblem =
	| { _tag: 'NoBaseline' }
	| { _tag: 'Fork'; from: string | null; migrations: string[] }
	| { _tag: 'Unreachable'; migration: string }
	| { _tag: 'RefNotHead'; ref: string; head: string | null };

export type MigrationGraphResult = { _tag: 'Ok'; head: string } | { _tag: 'Err'; problems: MigrationGraphProblem[] };

/**
 * Checks that the migrations are one chain from the baseline to the deploy ref. `prisma db migrate` only replays
 * existing edges, so a database stops at the end of its branch when two migrations start from the same state, and the
 * process that runs the deploy step exits. Any state on the chain is a state a deployed database may be at, so every
 * one of them must lead to the ref.
 */
export function analyzeMigrationGraph(edges: readonly MigrationEdge[], ref: string): MigrationGraphResult {
	const outgoing = new Map<string | null, MigrationEdge[]>();
	for (const edge of edges) outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);

	const problems: MigrationGraphProblem[] = [];
	for (const [from, starts] of outgoing) {
		if (starts.length > 1) problems.push({ _tag: 'Fork', from, migrations: starts.map(({ name }) => name).sort() });
	}

	if (!outgoing.has(null)) problems.push({ _tag: 'NoBaseline' });

	const visited = new Set<string>();
	let head: string | null = null;
	let next = outgoing.get(null)?.[0];
	while (next && !visited.has(next.name)) {
		visited.add(next.name);
		head = next.to;
		next = outgoing.get(next.to)?.[0];
	}

	for (const edge of edges) {
		if (!visited.has(edge.name) && !problems.some((problem) => problem._tag === 'Fork' && problem.migrations.includes(edge.name))) {
			problems.push({ _tag: 'Unreachable', migration: edge.name });
		}
	}

	if (head !== ref) problems.push({ _tag: 'RefNotHead', ref, head });
	if (problems.length > 0 || head === null) return { _tag: 'Err', problems };
	return { _tag: 'Ok', head };
}

/**
 * Describes a problem for the log of CI, in the words a reviewer acts on.
 */
export function describeProblem(problem: MigrationGraphProblem): string {
	switch (problem._tag) {
		case 'NoBaseline':
			return 'No migration starts from an empty database.';
		case 'Fork':
			return `These migrations start from the same state ${problem.from ?? 'empty'}: ${problem.migrations.join(', ')}. Rebase the newer one onto the other, then run \`prisma migration plan\` again.`;
		case 'Unreachable':
			return `The migration ${problem.migration} is not on the chain that starts at the baseline.`;
		case 'RefNotHead':
			return `refs/db.json is ${problem.ref}, but the chain ends at ${problem.head ?? 'no state'}.`;
	}
}

/**
 * Reads the migrations and the deploy ref of a migrations directory such as `migrations/app/`.
 */
export async function readMigrationGraph(directory: URL): Promise<{ edges: MigrationEdge[]; ref: string }> {
	const folders = (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory() && /^\d{8}T/.test(entry.name));
	const edges = await Promise.all(
		folders.map(async ({ name }) => {
			const { from, to } = JSON.parse(await readFile(new URL(`${name}/migration.json`, directory), 'utf8')) as {
				from: string | null;
				to: string;
			};
			return { name, from, to };
		})
	);
	const { hash } = JSON.parse(await readFile(new URL('refs/db.json', directory), 'utf8')) as { hash: string };
	return { edges, ref: hash };
}

async function main() {
	const argument = process.argv[2];
	const directory = argument ? pathToFileURL(argument.endsWith('/') ? argument : `${argument}/`) : new URL('../migrations/app/', import.meta.url);
	const { edges, ref } = await readMigrationGraph(directory);
	const result = analyzeMigrationGraph(edges, ref);

	if (result._tag === 'Ok') {
		console.log(`[migrations] ${edges.length} migrations form one chain that ends at the deploy ref ${result.head}.`);
		return;
	}

	for (const problem of result.problems) console.error(`[migrations] ${describeProblem(problem)}`);
	process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
