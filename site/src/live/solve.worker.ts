/** Solves for the page, off the thread that scrolls it. */

import { compare, type Comparison } from './solve';

export interface Question {
	id: number;
	netlist: unknown;
	ohms: number;
	maxStep: number;
}
export type Answer = { id: number; result: Comparison } | { id: number; error: string };

self.onmessage = async ({ data }: MessageEvent<Question>) => {
	const { id, netlist, ohms, maxStep } = data;
	let answer: Answer;
	try {
		answer = { id, result: await compare(netlist, ohms, maxStep) };
	} catch (cause) {
		answer = { id, error: cause instanceof Error ? cause.message : String(cause) };
	}
	self.postMessage(answer);
};
