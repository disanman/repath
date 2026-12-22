/** What a run looks like at an instant: the state the app's live layer is drawn from, kept between frames. */

import type { Vec2 } from '$lib/canvas/geometry';
import { createAnimationState, forget } from '$lib/schematic/animate';
import type { Theme } from '$lib/schematic/draw';
import { tick, type DynamicView } from '$lib/schematic/dynamic';
import type { TransientRun } from '$lib/engine';
import { prepareFlow, rescale, sampleFlow, sampleIndexAt, type FlowContext } from '$lib/schematic/flow';
import type { Schematic } from '$lib/schematic/model';
import type { compileSchematic } from '$lib/schematic/netlist';

export interface Subject {
	schematic: Schematic;
	compiled: ReturnType<typeof compileSchematic>;
	junctions: readonly Vec2[];
	running: boolean;
}

export class Moving {
	private flow: FlowContext | null = null;
	private planned: unknown = null;
	private last: number | null = null;
	private readonly animation = createAnimationState();
	/** Whether the current is drawn moving. */
	dots = true;

	/**
	 * `span` is how much of the run the dots' speed and the wires' colours are
	 * measured against, and `slowed` how many of the reader's seconds one of the
	 * run's takes.
	 */
	constructor(
		private readonly theme: Theme,
		private readonly span: number,
		private readonly slowed: number
	) {}

	/** Laid out again: the dots are somewhere else. */
	replan(): void {
		this.planned = null;
	}

	forget(): void {
		forget(this.animation);
	}

	at(subject: Subject, result: TransientRun, now: number): DynamicView {
		const { schematic, compiled, junctions, running } = subject;
		if (this.planned !== compiled.connectivity || !this.flow) {
			this.planned = compiled.connectivity;
			this.flow = prepareFlow(schematic, compiled.connectivity, compiled.names, result, undefined, compiled.portFlow);
			forget(this.animation);
			this.last = null;
		}
		const { flow } = this;
		if (this.last !== null && now < this.last) {
			this.last = null;
			forget(this.animation);
		}
		const index = sampleIndexAt(result.time, now);
		const since = this.last === null ? index : sampleIndexAt(result.time, this.last);
		rescale(flow, result, sampleIndexAt(result.time, now - this.span), index);
		const view: DynamicView = {
			schematic,
			frame: sampleFlow(flow, result, index, since),
			context: flow,
			animation: this.animation,
			netOfPoint: compiled.connectivity.netOfPoint,
			junctions,
			showVoltage: true,
			showCurrent: this.dots,
			showLight: true,
			showValues: false,
			running,
			time: now,
			stopTime: this.span,
			burnouts: NONE,
			displays: NONE,
			buzzers: NONE,
			servos: NONE,
			ink: this.theme.symbol,
			floating: NO_NETS,
			selection: NOTHING,
			selectionColour: this.theme.selection
		};
		// The dots go by the reader's clock, as in the app.
		tick(view, (now - (this.last ?? now)) * this.slowed);
		this.last = now;
		return view;
	}
}

export const NOTHING: ReadonlySet<string> = new Set();
export const NO_COLOURS: ReadonlyMap<number, string> = new Map();
const NO_NETS: ReadonlySet<number> = new Set();
const NONE: ReadonlyMap<string, never> = new Map<string, never>();
