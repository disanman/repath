/**
 * Runs, each in a thread of its own.
 *
 * The engine is synchronous: in the main thread a long run would keep the
 * server from hearing that it was cancelled. The run is asked to stop when its
 * time is up, and answers with what it measured; one that does not answer is
 * ended from here.
 */

import { fileURLToPath } from 'node:url';
import { parentPort, Worker, workerData } from 'node:worker_threads';
import { readCircuit } from '../core/circuit';
import { Refusal, refuse, type Fault } from '../core/faults';
import { simulateAc, simulateTransient, type AcAnswer, type Question, type TransientAnswer } from '../core/simulate';
import { loadEngine } from './engine';

export type Answer = TransientAnswer | AcAnswer;

const JOB = 'repath-run';

interface Job {
	kind: typeof JOB;
	text: string;
	question: Question;
	ac: boolean;
	seconds: number;
}

type Reply = { started: true } | { answer: Answer } | { faults: Fault[] } | { error: string };

/** After its time is up, how long a run has to notice and measure what it has. */
const GRACE = 5000;
/** How long the thread itself may take to start, on a machine with a lot else to do. */
const STARTING = 60_000;
/** Runs at once. Each has an engine and its samples in memory. */
const AT_ONCE = 2;

let running = 0;
const waiting: Array<() => void> = [];

/** Simulate a circuit, given the text of its file, for at most `seconds` of real time. */
export async function run(text: string, question: Question, ac: boolean, seconds: number, signal?: AbortSignal): Promise<Answer> {
	if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
	else running++;
	try {
		signal?.throwIfAborted();
		return await start({ kind: JOB, text, question, ac, seconds }, signal);
	} finally {
		const next = waiting.shift();
		if (next) next();
		else running--;
	}
}

async function start(job: Job, signal?: AbortSignal): Promise<Answer> {
	// Its output is kept from ours, which is the protocol's.
	const worker = new Worker(fileURLToPath(import.meta.url), { workerData: job, argv: [], stdout: true, stderr: true });
	let timer: NodeJS.Timeout | undefined;
	let abort: (() => void) | undefined;
	try {
		const reply = await new Promise<Reply>((resolve, reject) => {
			const message = `The run did not finish in ${job.seconds} s. Simulate less time, or allow more with timeout_s.`;
			const allow = (milliseconds: number) => {
				clearTimeout(timer);
				timer = setTimeout(() => resolve({ faults: [{ code: 'timed_out', message }] }), milliseconds);
			};
			allow(STARTING);
			worker.on('message', (said: Reply) => ('started' in said ? allow(job.seconds * 1000 + GRACE) : resolve(said)));
			worker.once('error', reject);
			worker.once('exit', () => reject(new Error('The run ended without an answer.')));
			abort = () => reject(signal!.reason);
			signal?.addEventListener('abort', abort, { once: true });
		});
		if ('answer' in reply) return reply.answer;
		if ('faults' in reply) throw new Refusal(reply.faults);
		throw new Error('error' in reply ? reply.error : 'The run ended without an answer.');
	} catch (cause) {
		if ((cause as { code?: string } | null)?.code === 'ERR_WORKER_OUT_OF_MEMORY') {
			return refuse({ code: 'out_of_memory', message: 'The run needs too much memory. Simulate less time.' });
		}
		throw cause;
	} finally {
		clearTimeout(timer);
		if (abort) signal?.removeEventListener('abort', abort);
		await worker.terminate();
	}
}

/** Whether this thread was started to run a circuit. */
export const isRun = (): boolean => (workerData as Job | null)?.kind === JOB;

/** The other side: do the one job this thread was started for. */
export async function serveRun(): Promise<void> {
	const { text, question, ac, seconds } = workerData as Job;
	let reply: Reply;
	try {
		loadEngine();
		const circuit = readCircuit(text);
		// From here, so that starting the thread is not charged to the run.
		parentPort!.postMessage({ started: true } satisfies Reply);
		const end = performance.now() + seconds * 1000;
		const stop = () => (performance.now() > end ? `It took more than ${seconds} s to run.` : null);
		reply = { answer: ac ? await simulateAc(circuit, question) : simulateTransient(circuit, question, stop) };
	} catch (cause) {
		reply = cause instanceof Refusal ? { faults: cause.faults } : { error: (cause as Error).message };
	}
	parentPort!.postMessage(reply);
}
