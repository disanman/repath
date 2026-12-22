/** The page's end of the worker that solves. It is started by the first question. */

import { checkNetlist } from './check';
import type { Comparison } from './solve';
import type { Answer, Question } from './solve.worker';

let worker: Worker | null = null;
let asked = 0;
const waiting = new Map<number, { done: (result: Comparison) => void; failed: (cause: Error) => void }>();

function start(): Worker {
	const made = new Worker(new URL('./solve.worker.ts', import.meta.url), { type: 'module' });
	made.onmessage = ({ data }: MessageEvent<Answer>) => {
		const asker = waiting.get(data.id);
		waiting.delete(data.id);
		if ('result' in data) asker?.done(data.result);
		else asker?.failed(new Error(data.error));
	};
	made.onerror = () => {
		for (const { failed } of waiting.values()) failed(new Error('The worker did not start.'));
		waiting.clear();
		worker = null;
	};
	return made;
}

/** Solve the ring with no step longer than `maxStep`, and hold every point against the formula. */
export function solve(ohms: number, maxStep: number): Promise<Comparison> {
	worker ??= start();
	const question: Question = { id: ++asked, netlist: checkNetlist(ohms), ohms, maxStep };
	return new Promise((done, failed) => {
		waiting.set(question.id, { done, failed });
		worker!.postMessage(question);
	});
}
