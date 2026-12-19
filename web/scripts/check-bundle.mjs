/**
 * Checks the built site for what the 3D board promises: someone who never
 * opens a board in 3D downloads none of it.
 *
 * Two things, read off `build/` after `vite build`:
 *
 * 1. No file loaded on a first visit holds three.js. A first visit loads the
 *    entry, every route node, and whatever those import statically.
 * 2. What the 3D board adds, three.js included, is within its budget.
 *
 * Raising the budget is a decision made in a pull request, as `RUST_VERSION`
 * is in `ci.yml`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

/** The most the 3D board may add to a visit that opens one, gzipped, in bytes. */
const BUDGET = 200_000;
/** A name only three.js's renderer has, and that minifying keeps: it is an exported class. */
const MARK = 'WebGLRenderer';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const immutable = join(web, 'build', '_app', 'immutable');

/** Every script of the build, by its path from `immutable/`. */
const sources = new Map();
for (const folder of readdirSync(immutable, { withFileTypes: true })) {
	if (!folder.isDirectory()) continue;
	for (const name of readdirSync(join(immutable, folder.name))) {
		if (name.endsWith('.js')) sources.set(`${folder.name}/${name}`, readFileSync(join(immutable, folder.name, name), 'utf8'));
	}
}
if (sources.size === 0) {
	console.error(`no scripts under ${relative(web, immutable)}: run the build first`);
	process.exit(1);
}

/** `import … from "./x.js"`, `import "./x.js"` and `export … from "./x.js"`: never `import("./x.js")`. */
const STATIC = /\b(?:import|export)\s*(?:[^"'()]*?\bfrom\s*)?["'](\.{1,2}\/[^"']+\.js)["']/g;

/** A file and everything it imports statically. */
function closure(roots) {
	const seen = new Set();
	const queue = [...roots];
	while (queue.length > 0) {
		const file = queue.pop();
		if (seen.has(file) || !sources.has(file)) continue;
		seen.add(file);
		for (const [, target] of sources.get(file).matchAll(STATIC)) queue.push(posix.join(posix.dirname(file), target));
	}
	return seen;
}

const gzipped = (file) => gzipSync(sources.get(file)).length;
const kB = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;

const first = closure([...sources.keys()].filter((file) => file.startsWith('entry/') || file.startsWith('nodes/')));
const marked = [...sources.keys()].filter((file) => sources.get(file).includes(MARK));

let failed = false;
if (marked.length === 0) {
	console.error(`no script holds ${MARK}: the check has nothing to look at`);
	failed = true;
}
for (const file of marked) {
	if (!first.has(file)) continue;
	console.error(`${file} holds three.js and is loaded on a first visit`);
	failed = true;
}

// What opening a board in 3D adds: every file that reaches three.js by static imports, which is the 3D
// component however the build splits it, with all it imports that a first visit had not.
const reaches = [...sources.keys()].filter((file) => marked.some((mark) => closure([file]).has(mark)));
const added = [...closure(reaches)].filter((file) => !first.has(file));
const size = added.reduce((sum, file) => sum + gzipped(file), 0);
console.log(`first visit: ${kB([...first].reduce((sum, file) => sum + gzipped(file), 0))} gzipped in ${first.size} scripts`);
console.log(`3D board: ${kB(size)} gzipped in ${added.length} scripts (budget ${kB(BUDGET)})`);
if (size > BUDGET) {
	console.error(`the 3D board is over its budget by ${kB(size - BUDGET)}`);
	failed = true;
}
process.exit(failed ? 1 : 0);
