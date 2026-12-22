/**
 * The ring, as a scope set to trigger on the press would draw it.
 *
 * It is the mark: a step that rises, overshoots, rings and settles, from blue
 * to green. Here the colour is measured. What is left of the energy that went
 * into the coil and the capacitor sets it, so the line turns green as the
 * circuit really comes to rest, and turning R1 up makes it green sooner.
 */

import { C1, L1, SUPPLY } from './circuit';
import { DEFAULT_FAMILY, logicFamily } from '$lib/schematic/logic';
import type { PageRun } from './run';

/** Signal blue and settled green, as the brand has them on a dark ground. */
const SIGNAL = [0x4e, 0xa8, 0xff];
const SETTLED = [0x7f, 0xe3, 0xa0];
/** Circuit time across the trace. */
export const SWEEP = 3.2e-3;
/** Volts at the foot and the top of the canvas. The first peak at the least R1 is 9.6 V. */
export const FOOT = -0.7;
export const TOP = 10.2;
/** Where a gate of the drawing's logic family switches, going up. */
const THRESHOLD = logicFamily(DEFAULT_FAMILY).v_ih;
/** Samples drawn in one colour: fewer is smoother and slower. */
const PIECE = 6;

const mix = (t: number) =>
	`rgb(${SIGNAL.map((from, i) => Math.round(SETTLED[i] + (from - SETTLED[i]) * t)).join(' ')})`;

interface Sweep {
	at: number;
	/** The finished sweep before this one, still glowing. */
	points: Array<{ x: number; y: number; hot: number }>;
	marks: Array<{ x: number; n: number }>;
}

export class Trace {
	private readonly ctx: CanvasRenderingContext2D;
	private width = 0;
	private height = 0;
	private ratio = 1;
	private current: Sweep | null = null;
	private before: Sweep | null = null;

	constructor(
		private readonly canvas: HTMLCanvasElement,
		private readonly run: PageRun
	) {
		this.ctx = canvas.getContext('2d')!;
	}

	resize(): void {
		const { width, height } = this.canvas.getBoundingClientRect();
		this.ratio = Math.min(window.devicePixelRatio || 1, 2);
		this.width = width;
		this.height = height;
		this.canvas.width = Math.round(width * this.ratio);
		this.canvas.height = Math.round(height * this.ratio);
		this.before = null;
		this.draw();
	}

	/** Where a voltage is, in pixels from the top of the canvas. */
	level(volts: number): number {
		return ((TOP - volts) / (TOP - FOOT)) * this.height;
	}

	draw(): void {
		const { run, ctx } = this;
		const ring = run.ring;
		const press = run.presses[run.presses.length - 1];
		ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
		ctx.clearRect(0, 0, this.width, this.height);
		this.rules();
		if (ring && press) this.sweeps(ring, press);
		// Last, and with an edge of the ground's colour: on a narrow page the trace falls across them.
		this.names();
	}

	private sweeps(ring: NonNullable<PageRun['ring']>, press: PageRun['presses'][number]): void {
		if (this.current?.at !== press.down) {
			this.before = this.current;
			this.current = { at: press.down, points: [], marks: [] };
		}
		this.trace(this.current, ring, press.down);
		if (this.before) this.stroke(this.before, 0.22, this.head);
		this.stroke(this.current, 1, 0);
		this.mark(this.current);
	}

	/** How far across the newest sweep has got. */
	private get head(): number {
		const points = this.current?.points;
		return points?.length ? points[points.length - 1].x : 0;
	}

	private trace(sweep: Sweep, ring: NonNullable<PageRun['ring']>, from: number): void {
		const { time, volts, amps } = ring;
		const press = this.run.presses.find((p) => p.down === from);
		let i = lowerBound(time, from);
		sweep.points = [];
		const full = 0.5 * C1 * SUPPLY * SUPPLY;
		let lastX = -1;
		for (; i < time.length; i++) {
			const x = ((time[i] - from) / SWEEP) * this.width;
			if (x > this.width) break;
			if (x - lastX < 0.6) continue;
			lastX = x;
			const rest = press && press.up !== null && time[i] > press.up ? 0 : SUPPLY;
			const energy = 0.5 * C1 * (volts[i] - rest) ** 2 + 0.5 * L1 * amps[i] ** 2;
			sweep.points.push({ x, y: this.level(volts[i]), hot: Math.min(Math.sqrt(energy / full), 1) });
		}
		sweep.marks = [];
		let n = 0;
		for (const edge of this.run.edges) {
			if (edge < from) continue;
			const x = ((edge - from) / SWEEP) * this.width;
			if (x > this.width) break;
			sweep.marks.push({ x, n: ++n });
		}
	}

	private stroke(sweep: Sweep, alpha: number, from: number): void {
		const { ctx } = this;
		const { points } = sweep;
		ctx.lineJoin = 'round';
		for (const [width, share] of alpha === 1 ? [[14, 0.1], [3.2, 1]] : [[2, 1]]) {
			ctx.lineWidth = width;
			// Round ends would lie over each other, and a glow seen through twice is a string of beads.
			ctx.lineCap = width > 4 ? 'butt' : 'round';
			ctx.globalAlpha = alpha * share;
			for (let i = 0; i < points.length - 1; i += PIECE) {
				if (points[i].x < from) continue;
				ctx.beginPath();
				ctx.moveTo(points[i].x, points[i].y);
				for (let k = 1; k <= PIECE && i + k < points.length; k++) ctx.lineTo(points[i + k].x, points[i + k].y);
				ctx.strokeStyle = mix(points[i].hot);
				ctx.stroke();
			}
		}
		ctx.globalAlpha = 1;
	}

	/** 0 V, 5 V and the level the gate switches at. */
	private rules(): void {
		const { ctx } = this;
		ctx.lineWidth = 1;
		for (const [volts, dash] of [
			[5, []],
			[0, []],
			[THRESHOLD, [2, 6]]
		] as const) {
			const y = Math.round(this.level(volts)) + 0.5;
			ctx.strokeStyle = dash.length ? '#6d7a8f' : '#2a3140';
			ctx.setLineDash([...dash]);
			ctx.beginPath();
			ctx.moveTo(0, y);
			ctx.lineTo(this.width, y);
			ctx.stroke();
			ctx.setLineDash([]);
		}
	}

	private names(): void {
		const { ctx } = this;
		ctx.font = '12px "Geist Mono Variable", ui-monospace, monospace';
		ctx.textAlign = 'right';
		ctx.textBaseline = 'bottom';
		ctx.lineJoin = 'round';
		ctx.lineWidth = 6;
		ctx.strokeStyle = '#0e1116';
		ctx.fillStyle = '#8a93a6';
		for (const [volts, text] of [
			[5, '5 V'],
			[0, '0 V'],
			[THRESHOLD, `U1 switches at ${THRESHOLD} V`]
		] as const) {
			const y = Math.round(this.level(volts)) - 4.5;
			ctx.strokeText(text, this.width - 16, y);
			ctx.fillText(text, this.width - 16, y);
		}
	}

	/** Each edge the counter took, numbered where the ring crossed. */
	private mark(sweep: Sweep): void {
		const { ctx } = this;
		const y = this.level(THRESHOLD);
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.font = '600 13px "Geist Mono Variable", ui-monospace, monospace';
		for (const { x, n } of sweep.marks) {
			ctx.fillStyle = '#0e1116';
			ctx.strokeStyle = '#e6eaf1';
			ctx.lineWidth = 1.5;
			ctx.beginPath();
			ctx.arc(x, y, 11, 0, Math.PI * 2);
			ctx.fill();
			ctx.stroke();
			ctx.fillStyle = '#e6eaf1';
			ctx.fillText(String(n), x, y + 0.5);
		}
	}
}

function lowerBound(times: Float64Array, at: number): number {
	let low = 0;
	let high = times.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (times[middle] < at) low = middle + 1;
		else high = middle;
	}
	return low;
}
