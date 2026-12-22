/** The recording of an agent at work, played again: each call, its answer, and the circuit as it then was. */

import type { Schematic } from '$lib/schematic/model';
import steps from '../../session/flasher.json';
import { CircuitView } from './view';

/** How long each call has before the next, in milliseconds: the ones that build something take longer to see. */
const HOLD = { built: 2600, other: 2000 };

const drawnBy = (step: (typeof steps)[number]) => ('drawn' in step ? step.drawn : undefined);

/** The circuit as a call left it: its own, or that of the last call before it that made one. */
export function circuitAfter(call: number) {
	for (let i = Math.min(call, steps.length - 1); i >= 0; i--) {
		const drawn = drawnBy(steps[i]);
		if (drawn) return { schematic: drawn.schematic as unknown as Schematic, stopTime: drawn.stopTime };
	}
	return null;
}

export interface Player {
	play(): void;
	wake(on: boolean): void;
}

export function openSession(host: HTMLElement, calls: HTMLButtonElement[], quietly: boolean): Player {
	const view = new CircuitView(host, !quietly);
	let shown: Schematic | null = null;
	let timer = 0;

	const go = async (call: number, landing: boolean) => {
		for (const [i, button] of calls.entries()) {
			button.setAttribute('aria-pressed', String(i === call));
			button.parentElement!.classList.toggle('later', i > call && landing);
		}
		const circuit = circuitAfter(call);
		host.classList.toggle('empty', !circuit);
		if (!circuit || circuit.schematic === shown) return;
		shown = circuit.schematic;
		await view.show(circuit.schematic, landing);
		await view.run(circuit.stopTime);
	};
	const stop = () => {
		clearTimeout(timer);
		for (const button of calls) button.parentElement!.classList.remove('later');
	};
	const from = (call: number) => {
		void go(call, true);
		if (call + 1 >= calls.length) return stop();
		timer = window.setTimeout(() => from(call + 1), drawnBy(steps[call]) ? HOLD.built : HOLD.other);
	};
	for (const [i, button] of calls.entries()) {
		button.addEventListener('click', () => {
			stop();
			void go(i, false);
		});
	}
	return {
		play() {
			stop();
			shown = null;
			view.clear();
			if (quietly) void go(calls.length - 1, false);
			else from(0);
		},
		wake: (on) => view.wake(on)
	};
}
