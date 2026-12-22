/** The ring at many values of R1, each a circuit solved here, each a line drawn when its answer comes. */

import { SPAN } from './solve';
import { solve } from './solver';
import { R1, SUPPLY } from './values';

const LINES = 48;
const MAX_STEP = 1.5e-6;
const TOP = 10;
/** From what rings longest to what does not ring: the colours of the trace at the top of the page. */
const LOUD = [78, 168, 255];
const QUIET = [127, 227, 160];

export const values = Array.from({ length: LINES }, (_, i) => R1.least * (R1.most / R1.least) ** (i / (LINES - 1)));

interface Line {
	at: number;
	time: Float64Array;
	volts: Float64Array;
}

export interface Fanned {
	points: number;
	ms: number;
	/** The largest gap to the formula in any of them, in volts. */
	worst: number;
}

export class Fan {
	private lines: Line[] = [];
	private busy = false;

	constructor(private readonly canvas: HTMLCanvasElement) {
		new ResizeObserver(() => this.draw()).observe(canvas);
	}

	/** Solve them all. `told` hears of each as it lands. */
	async run(told: (so: Fanned, count: number) => void): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.lines = [];
		this.draw();
		const so: Fanned = { points: 0, ms: 0, worst: 0 };
		try {
			for (const [i, ohms] of values.entries()) {
				const { time, engine, steps, ms, worst } = await solve(ohms, MAX_STEP);
				so.points += steps;
				so.ms += ms;
				so.worst = Math.max(so.worst, worst);
				const line = { at: i / (LINES - 1), time, volts: engine };
				this.lines.push(line);
				// At most a line to a frame: they are solved faster than they can be seen to be.
				await new Promise(requestAnimationFrame);
				this.stroke(line);
				told(so, this.lines.length);
			}
		} finally {
			this.busy = false;
		}
	}

	private draw(): void {
		const { canvas } = this;
		const { width, height } = canvas.getBoundingClientRect();
		const ratio = Math.min(window.devicePixelRatio || 1, 2);
		canvas.width = Math.round(width * ratio);
		canvas.height = Math.round(height * ratio);
		const ctx = canvas.getContext('2d')!;
		ctx.strokeStyle = '#2a3140';
		ctx.lineWidth = ratio;
		const y = Math.round(this.level(SUPPLY)) + 0.5;
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.lineTo(canvas.width, y);
		ctx.stroke();
		for (const line of this.lines) this.stroke(line);
	}

	private level(volts: number): number {
		return (1 - volts / TOP) * this.canvas.height;
	}

	private stroke({ at, time, volts }: Line): void {
		const { canvas } = this;
		const ctx = canvas.getContext('2d')!;
		const mix = LOUD.map((from, i) => Math.round(from + (QUIET[i] - from) * at));
		ctx.strokeStyle = `rgb(${mix.join(' ')} / 0.62)`;
		ctx.lineWidth = 1.4 * Math.min(window.devicePixelRatio || 1, 2);
		ctx.lineJoin = 'round';
		ctx.beginPath();
		for (let i = 0; i < time.length; i++) ctx.lineTo((time[i] / SPAN) * canvas.width, this.level(volts[i]));
		ctx.stroke();
	}
}

