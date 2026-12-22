/**
 * The app's Arduino compiler, in a thread of its own.
 *
 * It is GCC as WebAssembly, and its tools start each other without letting go
 * of the thread. The thread is kept between sketches, and the Arduino core it
 * builds is kept between sessions: those two are most of a first sketch's time.
 */

import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parentPort, Worker, workerData } from 'node:worker_threads';
import { explain, tooBig } from '$lib/arduino/messages';
import { prepareArduinoSketch, sketchIncludes } from '$lib/arduino/sketch';
import { refuse, Refusal } from '../core/faults';
import { Kept } from './cache';

const JOB = 'repath-compiler';
/** One that takes longer is stuck, or the machine is. */
const SECONDS = 180;
/**
 * How long a caller is kept waiting. Many clients give up on a tool after a
 * minute, and then nobody learns that asking again would do.
 */
const PATIENCE = 50;
/** The least there is to compile: what is left is the core. */
const BLANK = 'void setup() {}\nvoid loop() {}\n';

/** The command that failed, after what was wrong. It is long, and is not the sketch's to change. */
const COMMAND = /^avr-\S+ .*: exit status \d+$/gm;

/** Beside the program, or where the web app keeps it in a checkout. */
const FOLDERS = ['./avr', '../../web/static/avr'].map((folder) => fileURLToPath(new URL(folder, import.meta.url)));

interface Request {
	source: string;
	clock: number;
}

type Said = Reply | { step: string };
type Reply = { ok: true; hex: string; log: string } | { ok: false; log: string } | { error: string };

export interface Compiled {
	hex: string;
	/** What the compiler warned of. */
	log: string;
}

let worker: Worker | undefined;
/** One sketch at a time, a cancelled one included: it is left to finish, and costs less than starting again. */
let queue: Promise<unknown> = Promise.resolve();
/** Everybody who waits for the compiler: one that asks again hears of the work the first call began. */
const waiting = new Set<Progress>();
/** What was compiled last: for whoever was told to ask again. */
let latest: { request: Request; reply: Reply } | undefined;

/** Told what the compiler is at, as it goes. */
export type Progress = (step: string) => void;

/** Build the Arduino core before anybody waits for it. What goes wrong is told to the first sketch. */
export const warm = (clock: number): void => void compile(BLANK, clock).catch(() => {});

/** Compile a sketch for an ATmega328P at `clock` hertz. Refuses with the compiler's own messages. */
export async function compile(sketch: string, clock: number, signal?: AbortSignal, progress?: Progress): Promise<Compiled> {
	const folder = FOLDERS.find((at) => existsSync(join(at, 'manifest.json')));
	if (!folder) {
		return refuse({
			code: 'no_compiler',
			at: 'sketch',
			message: 'The Arduino compiler is not installed here. Give the compiled program as hex. In a checkout, `npm run avr` in web/ installs it.'
		});
	}
	const mine = queue.then(async () => {
		signal?.throwIfAborted();
		const request = { source: prepareArduinoSketch(sketch), clock };
		if (latest?.request.source === request.source && latest.request.clock === clock) return latest.reply;
		const reply = await ask(folder, request);
		latest = 'error' in reply ? undefined : { request, reply };
		return reply;
	});
	queue = mine.catch(() => {});
	if (progress) waiting.add(progress);
	const reply = await Promise.race([mine, aborted(signal), impatient()]).finally(() => progress && waiting.delete(progress));
	if ('error' in reply) throw new Error(reply.error);
	if (reply.ok) return reply;
	const log = reply.log.replace(COMMAND, '').trim();
	return refuse({
		code: 'does_not_compile',
		at: 'sketch',
		message: tooBig(log) ?? (explain(log, sketchIncludes(sketch)) || 'It does not compile.')
	});
}

const aborted = (signal?: AbortSignal) =>
	new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));

/** The work goes on after this, and its result is kept for the same question asked again. */
const impatient = () =>
	new Promise<never>((_, reject) => {
		const fault = {
			code: 'still_compiling',
			message: 'The compiler is still at work: the first sketch takes longest. Nothing is wrong with it. Make the same call again.'
		};
		setTimeout(() => reject(new Refusal([fault])), PATIENCE * 1000).unref();
	});

function ask(folder: string, request: Request): Promise<Reply> {
	const current = (worker ??= start(folder));
	return new Promise((resolve, reject) => {
		const done = () => {
			clearTimeout(timer);
			current.off('message', answered).off('error', broken).off('exit', ended);
		};
		const answered = (said: Said) => {
			if ('step' in said) return waiting.forEach((tell) => tell(said.step));
			done();
			resolve(said);
		};
		const broken = (cause: Error) => {
			done();
			reject(cause);
		};
		const ended = () => broken(new Error('The compiler ended without an answer.'));
		const timer = setTimeout(() => {
			broken(new Refusal([{ code: 'timed_out', at: 'sketch', message: `Compiling took more than ${SECONDS} s and was stopped.` }]));
			worker = undefined;
			void current.terminate();
		}, SECONDS * 1000);
		current.on('message', answered).on('error', broken).on('exit', ended);
		current.postMessage(request);
	});
}

function start(folder: string): Worker {
	// Its output is kept from ours, which is the protocol's.
	const made = new Worker(fileURLToPath(import.meta.url), { workerData: { kind: JOB, folder }, argv: [], stdout: true, stderr: true });
	const forget = () => {
		if (worker === made) worker = undefined;
	};
	made.on('error', forget).on('exit', forget);
	// The program may end while this waits for the next sketch.
	made.unref();
	return made;
}

// -- the other side -----------------------------------------------------------

type Files = Map<string, Uint8Array>;

interface Toolchain {
	run(argv: string[], options: object): unknown;
}

interface Modules {
	toolchain: { TOOLS: string[]; PREFIX: string; createToolchain(options: { tools: object; install: Files }): Toolchain };
	tar: { readTar(bytes: Uint8Array, prefix: string): Files };
	arduino: {
		ARDUINO_ROOT: string;
		LIBRARIES_ROOT: string;
		UNO: { fCpu: string };
		buildSketch(
			toolchain: Toolchain,
			options: { sketch: string; arduino: Files; libraries: Files; board: object; cache: Files }
		): { ok: boolean; hex?: string; log: string };
	};
}

/** Whether this thread was started to compile. */
export const isCompiler = (): boolean => (workerData as { kind?: string } | null)?.kind === JOB;

export function serveCompiler(): void {
	const { folder } = workerData as { folder: string };
	let build: Promise<(request: Request) => Reply> | undefined;
	parentPort!.on('message', async (request: Request) => {
		let reply: Reply;
		try {
			reply = (await (build ??= load(folder)))(request);
		} catch (cause) {
			build = undefined;
			reply = { error: (cause as Error).message };
		}
		parentPort!.postMessage(reply);
	});
}

/** Start the compiler from the files the web app serves. The same as `compile.worker.ts` does, from a disk. */
async function load(folder: string): Promise<(request: Request) => Reply> {
	const { version, libraries, tools: renamed = {} } = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as {
		version: string;
		libraries: string[];
		tools?: Record<string, string>;
	};
	const bytes = (path: string) => new Uint8Array(readFileSync(join(folder, version, path)));
	const module = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(folder, version, path)).href);
	const [toolchain, tar, arduino] = (await Promise.all(
		['toolchain', 'tar', 'arduino'].map((name) => module(`runtime/${name}.mjs`))
	)) as [Modules['toolchain'], Modules['tar'], Modules['arduino']];
	const tools = await Promise.all(
		toolchain.TOOLS.map(async (name) => {
			const file = renamed[name] ?? name;
			const [factory, wasm] = await Promise.all([module(`tools/${file}.mjs`), WebAssembly.compile(bytes(`tools/${file}.wasm`))]);
			return [name, { factory: factory.default, module: wasm }] as const;
		})
	);
	const chain = toolchain.createToolchain({
		tools: Object.fromEntries(tools),
		install: tar.readTar(bytes('install.tar'), toolchain.PREFIX)
	});
	const core = tar.readTar(bytes('arduino.tar'), arduino.ARDUINO_ROOT);
	const own: Files = new Map(libraries.map((path) => [`${arduino.LIBRARIES_ROOT}/${path}`, bytes(`libraries/${path}`)]));
	const cache = new Kept('core', version);
	const watched = {
		...chain,
		run: (argv: string[], options: object) => {
			const source = argv.find((arg) => /\.(c|cpp|S)$/.test(arg));
			parentPort!.postMessage({ step: source ? basename(source) : argv[0] } satisfies Said);
			return chain.run(argv, options);
		}
	};
	return ({ source, clock }) => {
		const { ok, hex, log } = arduino.buildSketch(watched, {
			sketch: source,
			arduino: core,
			libraries: own,
			board: { ...arduino.UNO, fCpu: `${clock}L` },
			cache
		});
		return ok && hex ? { ok: true, hex, log } : { ok: false, log };
	};
}
