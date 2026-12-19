// Puts what the in-browser Arduino compiler fetches under static/avr/, from the
// pinned repath-sim/avr-toolchain-wasm release and any extra libraries in
// arduino/libraries. npm runs it before dev and build; the output is not committed.
//
// The files go in static/avr/<version>/, named by a hash of their bytes, and
// static/avr/manifest.json names that version: a page opened before a deploy
// then finds its version missing, instead of mixing its files with the new ones.
//
// The release archive is cached in web/.cache/avr, which `npm ci` leaves alone. Offline
// with no cached archive, dev warns and keeps what is staged already; build stops.

import { createHash, randomUUID } from 'node:crypto';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { loadEnv } from 'vite';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');

// A build that loads the compiler from another address (VITE_COMPILER_URL) has no use for
// a copy in the site: it would be published beside the page and never read.
// The mode is the first argument (development, production); Vite's own .env files
// are read as Vite would.
const mode = process.argv[2] ?? 'production';
const dev = mode === 'development';
const compilerUrl = process.env.VITE_COMPILER_URL ?? loadEnv(mode, web, 'VITE_').VITE_COMPILER_URL ?? '';
if (compilerUrl.trim()) {
	rmSync(join(web, 'static', 'avr'), { recursive: true, force: true });
	console.log('VITE_COMPILER_URL is set: not copying the compiler into the site.');
	process.exit(0);
}

const RELEASE_VERSION = '1.0.0';
const RELEASE_TAG = `v${RELEASE_VERSION}`;
const ARCHIVE_NAME = `avr-toolchain-wasm-${RELEASE_VERSION}.tar.gz`;
const RELEASE_URL = `https://github.com/repath-sim/avr-toolchain-wasm/releases/download/${RELEASE_TAG}/${ARCHIVE_NAME}`;
const ARCHIVE_SHA256 = '849496c2e1f8542cf79d0981dc31bb50e7896b1fc1c7944cf5a0b4a799ed3f9c';

const cacheDir = join(web, '.cache', 'avr');
const cachedArchive = join(cacheDir, ARCHIVE_NAME);
const root = join(web, 'static', 'avr');
/**
 * Where the files are gathered before their version is known: one folder per run,
 * so a build and a test run at once do not take each other's files away.
 */
const out = join(root, `.staging-${process.pid}`);

/** An archive that is not the pinned one: never something to go on without. */
class WrongArchive extends Error {}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Downloads the pinned release archive if not already cached, checking its SHA-256. */
async function loadArchive() {
	// A bad copy stays until a checked one replaces it: another run may be doing that now.
	try {
		const data = readFileSync(cachedArchive);
		if (sha256(data) === ARCHIVE_SHA256) return data;
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
	}
	console.log(`Downloading ${ARCHIVE_NAME} from ${RELEASE_URL}...`);
	const response = await fetch(RELEASE_URL);
	if (!response.ok) {
		throw new Error(`Could not download ${RELEASE_URL}: HTTP ${response.status} ${response.statusText}`);
	}
	const data = Buffer.from(await response.arrayBuffer());
	const actual = sha256(data);
	if (actual !== ARCHIVE_SHA256) {
		throw new WrongArchive(`SHA-256 mismatch for ${ARCHIVE_NAME}: expected ${ARCHIVE_SHA256}, got ${actual}`);
	}
	mkdirSync(cacheDir, { recursive: true });
	const tmp = join(cacheDir, `.${ARCHIVE_NAME}.${process.pid}`);
	writeFileSync(tmp, data);
	renameSync(tmp, cachedArchive);
	return data;
}

/** Extracts regular files from a POSIX ustar buffer into `dest`, stripping the leading folder. */
function extractTar(tar, dest) {
	const prefix = `avr-toolchain-wasm-${RELEASE_VERSION}/`;
	const text = (start, length) =>
		tar
			.subarray(start, start + length)
			.toString('utf8')
			.replace(/\0.*$/, '');
	let count = 0;
	for (let at = 0; at + 512 <= tar.length; ) {
		const header = tar.subarray(at, at + 512);
		if (header.every((b) => b === 0)) break;
		const name = text(at, 100);
		const dirPrefix = text(at + 345, 155);
		const full = dirPrefix ? `${dirPrefix}/${name}` : name;
		const size = parseInt(text(at + 124, 12).trim() || '0', 8);
		const type = tar[at + 156];
		const dataStart = at + 512;
		at = dataStart + Math.ceil(size / 512) * 512;
		if (type !== 0 && type !== 48) continue; // Regular file only ('\0' or '0').
		if (!full.startsWith(prefix)) continue;
		const rel = full.slice(prefix.length);
		// Nothing outside `dest`: no absolute path, `..`, drive letter or backslash (a separator on Windows).
		if (!rel || rel.startsWith('/') || rel.includes('\\') || /^[A-Za-z]:/.test(rel) || rel.split('/').includes('..')) {
			throw new Error(`Refusing to extract unexpected path from archive: ${full}`);
		}
		const target = join(dest, ...rel.split('/'));
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, tar.subarray(dataStart, dataStart + size));
		count++;
	}
	return count;
}

/**
 * A served name for each tool whose file name sirv, the server behind `vite preview`, would refuse:
 * it takes `+.` for the start of a dotfile, so `avr-g++.wasm` is a 404 there. The manifest maps each
 * tool to its file; other hosts may refuse such names too. Any other unusual name stops the copy.
 */
function renameTools(dir) {
	const files = {};
	const tools = join(dir, 'tools');
	for (const file of readdirSync(tools)) {
		if (!file.includes('+')) continue;
		const tool = file.replace(/\.(mjs|wasm)$/, '');
		const served = tool.replaceAll('+', 'x');
		const renamed = file.replace(tool, served);
		if (existsSync(join(tools, renamed))) throw new Error(`Cannot rename tools/${file}: tools/${renamed} exists`);
		renameSync(join(tools, file), join(tools, renamed));
		files[tool] = served;
	}
	const walk = (at) => {
		for (const entry of readdirSync(at, { withFileTypes: true })) {
			const path = join(at, entry.name);
			if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(entry.name)) {
				throw new Error(`Cannot serve ${relative(dir, path)}: rename it in copy-avr.mjs`);
			}
			if (entry.isDirectory()) walk(path);
		}
	};
	walk(dir);
	return files;
}

/** How long to wait for another run's publish lock before giving up (ms). */
const LOCK_WAIT_MS = 30_000;
/** Delay between lock retries: short enough not to slow a queued run, gentle on the filesystem. */
const LOCK_POLL_MS = 50;

/**
 * Serializes publishing a version folder, updating manifest.json and pruning old
 * folders so two concurrent runs with different outputs cannot delete each other's
 * published version while manifest.json still names it. A lock a killed run left
 * behind is never taken over: a run that only seems dead (paused, or slow) may still be
 * publishing, so the waiting run gives up and says to remove it.
 */
function withPublishLock(fn) {
	const lock = join(root, '.publish.lock');
	// Who holds it: named in the timeout message, and a run removes the lock only while it is its own.
	const owner = join(lock, 'owner');
	const token = `${process.pid}-${randomUUID()}`;
	const deadline = Date.now() + LOCK_WAIT_MS;
	const wait = new Int32Array(new SharedArrayBuffer(4));
	while (true) {
		try {
			mkdirSync(lock);
			try {
				writeFileSync(owner, token);
			} catch (error) {
				rmSync(lock, { recursive: true, force: true });
				throw error;
			}
			break;
		} catch (error) {
			if (error?.code !== 'EEXIST') throw error;
			if (Date.now() >= deadline) {
				let holder = 'another run';
				try {
					const pid = readFileSync(owner, 'utf8').split('-')[0];
					if (pid) holder = `process ${pid}`;
				} catch {
					// Released, or not yet named: the generic wording will do.
				}
				throw new Error(`Timed out waiting for ${lock}, held by ${holder}. Remove it if no copy-avr run is active.`);
			}
			Atomics.wait(wait, 0, 0, LOCK_POLL_MS);
		}
	}
	try {
		return fn();
	} finally {
		let held = false;
		try {
			held = readFileSync(owner, 'utf8') === token;
		} catch {
			// Gone already: nothing of this run's to remove.
		}
		if (held) rmSync(lock, { recursive: true, force: true });
	}
}

async function main() {
	let archive;
	try {
		archive = await loadArchive();
	} catch (error) {
		if (!dev || error instanceof WrongArchive) throw error;
		// Offline, say: the dev server can start without the compiler, and keeps one staged before.
		const next = existsSync(join(root, 'manifest.json'))
			? 'Using the compiler already in static/avr.'
			: 'Compile will not work until this succeeds.';
		console.warn(`Could not get ${ARCHIVE_NAME}: ${error.message}\n${next}`);
		return;
	}
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	const extracted = extractTar(gunzipSync(archive), out);
	const tools = renameTools(out);

	// Extra libraries compiled from source in the browser, each under libraries/<name>/.
	const libraries = [];
	const libraryNames = [];
	const sources = join(web, 'arduino', 'libraries');
	if (existsSync(sources)) {
		for (const name of readdirSync(sources).sort()) {
			const dir = join(sources, name);
			const files = readdirSync(dir)
				.filter((f) => /\.(h|cpp|c)$/.test(f))
				.sort();
			if (files.length === 0) continue;
			libraryNames.push(name);
			for (const f of files) {
				cpSync(join(dir, f), join(out, 'libraries', name, f));
				libraries.push(`${name}/${f}`);
			}
		}
	}

	const listing = {
		release: `repath-sim/avr-toolchain-wasm@${RELEASE_TAG}`,
		libraries,
		tools
	};

	// The bytes of everything served, so an edited library or a new release
	// reaches browsers that cached the old files under the same names.
	const hash = createHash('sha256').update(JSON.stringify(listing));
	const walk = (dir) =>
		readdirSync(dir, { withFileTypes: true })
			.sort((a, b) => (a.name < b.name ? -1 : 1))
			.forEach((entry) => {
				const path = join(dir, entry.name);
				// The same hash on every system: paths with forward slashes.
				if (entry.isDirectory()) walk(path);
				else hash.update(relative(out, path).split(sep).join('/')).update(readFileSync(path));
			});
	walk(out);
	listing.version = hash.digest('hex').slice(0, 12);

	withPublishLock(() => {
		// Publish: the version's folder first, then the manifest that names it, replaced in one step.
		// Another run that made the same files has published them already.
		const published = join(root, listing.version);
		try {
			renameSync(out, published);
		} catch (error) {
			if (!existsSync(published)) throw error;
			rmSync(out, { recursive: true, force: true });
		}
		// The notice stays beside the manifest too, where someone looking for it starts.
		cpSync(join(published, 'NOTICE.md'), join(root, 'NOTICE.md'));
		writeFileSync(join(root, `.manifest-${process.pid}.json`), JSON.stringify(listing));
		renameSync(join(root, `.manifest-${process.pid}.json`), join(root, 'manifest.json'));
		// Older versions go: a page still on one finds it missing and starts again on this one.
		for (const entry of readdirSync(root)) {
			if (/^[0-9a-f]{12}$/.test(entry) && entry !== listing.version) {
				rmSync(join(root, entry), { recursive: true, force: true });
			}
		}
	});
	console.log(
		`static/avr: ${listing.release} (${extracted} files)${libraryNames.length ? `, libraries: ${libraryNames.join(', ')}` : ''}`
	);
}

main().catch((error) => {
	rmSync(out, { recursive: true, force: true });
	console.error(error);
	process.exit(1);
});
