import { access, readFile, readdir } from "node:fs/promises";

const directory = new URL("../migrations/app/", import.meta.url);

async function readJson<T>(path: string): Promise<T> {
	return JSON.parse(await readFile(new URL(path, directory), "utf8")) as T;
}

test("the deploy ref points to committed contract artifacts", async () => {
	const { hash } = await readJson<{ hash: string }>("refs/db.json");

	for (const file of ["contract.json", "contract.d.ts"]) {
		await expect(
			access(new URL(`../snapshots/${hash}/${file}`, directory)),
		).resolves.toBeUndefined();
	}
});

test("the deploy ref is reachable from the already deployed warning appeals contract", async () => {
	const { hash } = await readJson<{ hash: string }>("refs/db.json");
	const { to: appeals } = await readJson<{ to: string }>(
		"20261204T1604_add_appeals_warnings/migration.json",
	);
	const folders = (await readdir(directory, { withFileTypes: true })).filter(
		(entry) => entry.isDirectory() && /^\d{8}T/.test(entry.name),
	);
	const edges = await Promise.all(
		folders.map(({ name }) =>
			readJson<{ from: string; to: string }>(`${name}/migration.json`),
		),
	);
	const visited = new Set([appeals]);
	const pending = [appeals];

	while (pending.length > 0) {
		const from = pending.pop();
		for (const edge of edges) {
			if (edge.from !== from || visited.has(edge.to)) continue;
			visited.add(edge.to);
			pending.push(edge.to);
		}
	}

	expect(visited.has(hash)).toBe(true);
});
