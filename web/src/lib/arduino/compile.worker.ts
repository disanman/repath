// Compiles an Arduino sketch for the ATmega328P in the browser using
// repath-sim/avr-toolchain-wasm, served from static/avr by scripts/copy-avr.mjs.
// The page loads none of it: this worker starts on the first Compile and
// fetches what it needs then.
//
// The tools start each other synchronously, nested in their caller, which a
// browser allows only off the main thread: hence the worker.
//
// static/avr/manifest.json names the current build, whose files are under
// static/avr/<version>/: a tab opened before a deploy finds its version gone,
// rather than mixing old files with new ones, and starts again on the new one.

import type { CompileReply, CompileRequest } from './compile';

interface Manifest {
	version: string;
	libraries: string[];
	/** The file name of each tool served under another, as `avr-gxx` for `avr-g++`: see copy-avr.mjs. */
	tools?: Record<string, string>;
}

interface Board {
	mcu: string;
	fCpu: string;
	board: string;
	variant: string;
}

interface BuildResult {
	ok: boolean;
	hex?: string;
	log: string;
	libraries: string[];
}

interface ToolchainRuntime {
	toolchain: unknown;
	arduino: Map<string, Uint8Array>;
	libraries: Map<string, Uint8Array>;
	uno: Board;
	buildSketch: (
		toolchain: unknown,
		options: {
			sketch: string;
			arduino: Map<string, Uint8Array>;
			libraries: Map<string, Uint8Array>;
			board: Board;
			cache: Map<string, Uint8Array>;
		}
	) => BuildResult;
	/** core.a by board and clock, kept between sketches for this release. */
	cache: Map<string, Uint8Array>;
}

const scope = self as unknown as {
	postMessage(message: CompileReply): void;
	onmessage: ((event: MessageEvent<CompileRequest>) => void) | null;
};

let base = '';
let manifest: Promise<Manifest> | undefined;
let runtime: Promise<ToolchainRuntime> | undefined;
/** Whether everything the first Compile fetches has arrived, so later ones skip the 'download' stage. */
let downloaded = false;
/** How many times each module failed to import, for a fresh URL on the next try. */
const failedImports = new Map<string, number>();

/** A file of the version this worker holds is no longer there: the site was deployed since. */
class StaleVersion extends Error {}

/**
 * The response, if it is the file asked for. A host that answers a missing file
 * with its app's page (a single-page fallback) says 200 and sends HTML, which
 * would otherwise reach the compiler as a tar archive or a tool.
 */
function checked(response: Response, what: string, versioned: boolean): Response {
	const html = (response.headers.get('content-type') ?? '').includes('text/html');
	if (response.ok && !html) return response;
	if (versioned && (response.status === 404 || html)) throw new StaleVersion();
	throw new Error(
		`Could not load the compiler's ${what} (${html ? 'the site sent a page instead' : response.status}). ` +
			'Reload the page and compile again.'
	);
}

/**
 * `fetch`, with a failure of the network itself (offline, a host that does not allow
 * this page to read it) said in words: the browser's own is just "Failed to fetch".
 */
async function get(url: string, what: string, init?: RequestInit): Promise<Response> {
	try {
		return await fetch(url, init);
	} catch {
		throw new Error(`Could not download the compiler's ${what}. Check your connection, then compile again.`);
	}
}

async function fetchBytes(path: string, version: string): Promise<Uint8Array> {
	const response = await get(`${base}${version}/${path}`, path);
	return new Uint8Array(await checked(response, path, true).arrayBuffer());
}

async function loadModule<T>(path: string, version: string): Promise<T> {
	const key = `${version}/${path}`;
	const at = `${base}${version}/${path}`;
	// A browser keeps a failed import for its URL: a retry asks for a new one.
	const attempt = failedImports.get(key) ?? 0;
	try {
		return (await import(/* @vite-ignore */ attempt ? `${at}?retry=${attempt}` : at)) as T;
	} catch {
		failedImports.set(key, attempt + 1);
		// An import that failed says little: ask the server what is there.
		checked(await get(at, path, { method: 'HEAD' }), path, true);
		throw new Error(`Could not load the compiler's ${path}. Reload the page and compile again.`);
	}
}

function loadManifest(): Promise<Manifest> {
	manifest ??= get(`${base}manifest.json`, 'manifest', { cache: 'no-cache' }).then(async (response) => {
		const found = (await checked(response, 'manifest', false).json()) as Manifest;
		// Names of a folder and files in the build, not paths out of it.
		const files = Object.values(found?.tools ?? {});
		if (!/^[0-9a-f]{12}$/.test(String(found?.version)) || !files.every((file) => /^[\w-]+$/.test(String(file)))) {
			throw new Error("The compiler's manifest is not one this page understands. Reload the page and compile again.");
		}
		return found;
	});
	const loading = manifest;
	loading.catch(() => manifest === loading && (manifest = undefined));
	return loading;
}

function loadRuntime(): Promise<ToolchainRuntime> {
	runtime ??= (async () => {
		const { version, libraries: libraryPaths = [], tools: renamed = {} } = await loadManifest();
		const [toolchainMod, tarMod, arduinoMod] = await Promise.all([
			loadModule<{
				createToolchain: (options: { tools: Record<string, unknown>; install: Map<string, Uint8Array> }) => unknown;
				PREFIX: string;
				TOOLS: string[];
			}>('runtime/toolchain.mjs', version),
			loadModule<{ readTar: (bytes: Uint8Array, prefix: string) => Map<string, Uint8Array> }>('runtime/tar.mjs', version),
			loadModule<{
				buildSketch: ToolchainRuntime['buildSketch'];
				ARDUINO_ROOT: string;
				LIBRARIES_ROOT: string;
				UNO: Board;
			}>('runtime/arduino.mjs', version)
		]);

		const [toolEntries, installBytes, arduinoBytes, libraryEntries] = await Promise.all([
			Promise.all(
				toolchainMod.TOOLS.map(async (name) => {
					const file = Object.hasOwn(renamed, name) ? renamed[name] : name;
					const [factoryMod, module] = await Promise.all([
						loadModule<{ default: unknown }>(`tools/${file}.mjs`, version),
						get(`${base}${version}/tools/${file}.wasm`, `${file}.wasm`).then(async (response) => {
							checked(response, `${file}.wasm`, true);
							// Streaming needs the server to say application/wasm; not every host does.
							// Exactly that type: one with a parameter is refused too.
							return response.headers.get('content-type')?.trim().toLowerCase() === 'application/wasm'
								? WebAssembly.compileStreaming(response)
								: WebAssembly.compile(await response.arrayBuffer());
						})
					]);
					return [name, { factory: factoryMod.default, module }] as const;
				})
			),
			fetchBytes('install.tar', version),
			fetchBytes('arduino.tar', version),
			Promise.all(
				libraryPaths.map(
					async (path) => [`${arduinoMod.LIBRARIES_ROOT}/${path}`, await fetchBytes(`libraries/${path}`, version)] as const
				)
			)
		]);

		const tools = Object.fromEntries(toolEntries);
		const toolchain = toolchainMod.createToolchain({
			tools,
			install: tarMod.readTar(installBytes, toolchainMod.PREFIX)
		});
		const arduino = tarMod.readTar(arduinoBytes, arduinoMod.ARDUINO_ROOT);
		const libraries = new Map<string, Uint8Array>(libraryEntries);
		return {
			toolchain,
			arduino,
			libraries,
			uno: arduinoMod.UNO,
			buildSketch: arduinoMod.buildSketch,
			cache: new Map<string, Uint8Array>()
		};
	})();
	const loading = runtime;
	loading.catch(() => runtime === loading && (runtime = undefined));
	return loading;
}

async function compile({ source, fCpu }: CompileRequest, progress: (stage: 'download' | 'compile') => void) {
	const fresh = !downloaded;
	if (fresh) progress('download');
	const loaded = await loadRuntime();
	downloaded = true;
	progress('compile');

	const board: Board = { ...loaded.uno, fCpu: `${fCpu}L` };
	const result = loaded.buildSketch(loaded.toolchain, {
		sketch: source,
		arduino: loaded.arduino,
		libraries: loaded.libraries,
		board,
		cache: loaded.cache
	});
	if (!result.ok || !result.hex) {
		throw new Error(tooBig(result.log) ?? (result.log.trim() || 'Compiling failed.'));
	}
	return { hex: result.hex, diagnostics: result.log };
}

/** The linker's complaint about a sketch too big for the chip, said the way the Arduino IDE says it. */
function tooBig(message: string): string | undefined {
	const data = /region [`']?data'? overflowed by (\d+) bytes|not within region [`']?data/.exec(message);
	const text = /region [`']?text'? overflowed by (\d+) bytes|not within region [`']?text/.exec(message);
	if (text) {
		return (
			`Sketch too big: it needs ${text[1] ? `${text[1]} bytes more than` : 'more than'} the Uno's 32,768 bytes of flash. ` +
			`Make it smaller, or use less text and fewer tables.\n\n${message}`
		);
	}
	if (data) {
		return (
			`Not enough memory: the sketch's global variables need ${data[1] ? `${data[1]} bytes more than` : 'more than'} ` +
			`the Uno's 2,048 bytes of RAM. Make arrays smaller, or keep constant text in flash with F("...").\n\n${message}`
		);
	}
	return undefined;
}

/** Forgets the version held, so the next Compile reads the manifest and fetches afresh. */
function forget() {
	manifest = undefined;
	runtime = undefined;
	downloaded = false;
}

scope.onmessage = async ({ data }) => {
	base = data.base;
	const progress = (stage: 'download' | 'compile') => scope.postMessage({ id: data.id, stage });
	try {
		let result;
		try {
			result = await compile(data, progress);
		} catch (cause) {
			if (!(cause instanceof StaleVersion)) throw cause;
			// The site was deployed since this worker read the manifest: once more, on the new version.
			forget();
			result = await compile(data, progress).catch((again) => {
				throw again instanceof StaleVersion
					? new Error("Could not load the compiler's files. Reload the page and compile again.")
					: again;
			});
		}
		scope.postMessage({ id: data.id, ok: true, ...result });
	} catch (cause) {
		scope.postMessage({ id: data.id, ok: false, error: cause instanceof Error ? cause.message : String(cause) });
	}
};
