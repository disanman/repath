/**
 * Checks that the project has one version: the same number in the workspace's
 * Cargo.toml, the lock files, both packages and the newest heading of the
 * changelog. The MCP server reports the CLI's, so that one is the number an
 * agent sees; the app shows the web package's.
 *
 * A release bumps all of them in one commit, and this is what notices the one
 * that was missed. See "Versions" in CONTRIBUTING.md.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => readFileSync(resolve(root, file), 'utf8');
const json = (file) => JSON.parse(read(file));

/** Every place a version is written, by where. */
const found = new Map();
const note = (where, version) => found.set(where, version ?? '(not found)');

note('Cargo.toml', /\[workspace\.package\][^[]*?\nversion = "([^"]+)"/.exec(read('Cargo.toml'))?.[1]);
const lock = read('Cargo.lock');
for (const crate of ['repath-core', 'repath-wasm']) {
	note(`Cargo.lock (${crate})`, new RegExp(`name = "${crate}"\\nversion = "([^"]+)"`).exec(lock)?.[1]);
}
for (const folder of ['web', 'cli']) {
	note(`${folder}/package.json`, json(`${folder}/package.json`).version);
	const locked = json(`${folder}/package-lock.json`);
	note(`${folder}/package-lock.json`, locked.version);
	note(`${folder}/package-lock.json (root package)`, locked.packages?.['']?.version);
}
note('CHANGELOG.md (newest heading)', /^## (\d+\.\d+\.\d+) — /m.exec(read('CHANGELOG.md'))?.[1]);

const versions = new Set(found.values());
if (versions.size === 1 && !versions.has('(not found)')) {
	console.log(`one version, ${[...versions][0]}, in ${found.size} places`);
} else {
	for (const [where, version] of found) console.error(`${where}: ${version}`);
	console.error('the project has one version, and these do not agree or were not found');
	process.exit(1);
}
