/**
 * The engine against the formula.
 *
 * The ringing circuit has an answer in closed form, so the page can hold the
 * engine to it. The run here is the same resistor, coil and capacitor behind a
 * source that steps, not the page's own run: a hand on a switch has no formula.
 */

import { ensureEngine, LiveRun } from '$lib/engine';
import { compileSchematic } from '$lib/schematic/netlist';
import { defaultParams, type Instance, type Rotation, type Schematic, type Wire } from '$lib/schematic/model';
import { C1, L1, SUPPLY } from './circuit';

/** How long the comparison runs. */
export const SPAN = 3e-3;

const PERIOD = 20e-3;

export interface Comparison {
	time: Float64Array;
	engine: Float64Array;
	formula: Float64Array;
	/** The largest gap between the two, in volts, and when. */
	worst: number;
	worstAt: number;
	peak: { engine: number; formula: number };
	/** Timepoints solved, and how long it took. */
	steps: number;
	ms: number;
}

/** The comparison as a circuit, to be opened in the app. */
export function checkCircuit(ohms: number): Schematic {
	let made = 0;
	const part = (kind: string, name: string, x: number, y: number, rotation: Rotation, params = {}): Instance => ({
		id: `c${++made}`,
		kind,
		name,
		x,
		y,
		rotation,
		params: { ...defaultParams(kind), ...params }
	});
	const wire = (...points: Array<[number, number]>): Wire => ({
		id: `c${++made}`,
		points: points.map(([x, y]) => ({ x, y }))
	});
	return {
		instances: [
			part('vsource', 'V1', 0, 40, 0, { waveform: 'pulse', value: SUPPLY, offset: 0, frequency: 1 / PERIOD, duty: 0.5 }),
			part('ground', 'GND1', 0, 90, 0),
			part('resistor', 'R1', 70, 0, 0, { resistance: ohms }),
			part('inductor', 'L1', 160, 0, 0, { inductance: L1 }),
			part('capacitor', 'C1', 220, 40, 90, { capacitance: C1 }),
			part('ground', 'GND2', 220, 90, 0)
		],
		wires: [
			wire([0, 10], [0, 0], [40, 0]),
			wire([0, 70], [0, 80]),
			wire([100, 0], [130, 0]),
			wire([190, 0], [220, 0], [220, 10]),
			wire([220, 70], [220, 80])
		]
	};
}

/**
 * The capacitor's voltage after a source rises from 0 to `SUPPLY` in `rise`
 * seconds, into a series R, L and C at rest.
 *
 * The response to a ramp is the integral of the response to a step, so it is
 * the difference of two of those integrals. The roots are a pair of complex
 * numbers while it rings, and two real ones when it does not.
 */
export function rlcStep(ohms: number, rise: number): (t: number) => number {
	const a = ohms / (2 * L1);
	const square = 1 / (L1 * C1) - a * a;
	const w = Math.sqrt(Math.abs(square));
	/** The step response's integral from 0 to t, for a step of one volt. */
	const area = (t: number): number => {
		if (t <= 0) return 0;
		if (square > 0) {
			// s1 = -a + jw. The integral is t + Im((s2 / s1)(exp(s1 t) - 1)) / w.
			const size = a * a + w * w;
			const re = (a * a - w * w) / size;
			const im = (2 * a * w) / size;
			const fall = Math.exp(-a * t);
			return t + (re * fall * Math.sin(w * t) + im * (fall * Math.cos(w * t) - 1)) / w;
		}
		const s1 = -a + w;
		const s2 = -a - w;
		return t + ((s2 / s1) * Math.expm1(s1 * t) - (s1 / s2) * Math.expm1(s2 * t)) / (s1 - s2);
	};
	return (t) => (SUPPLY * (area(t) - area(t - rise))) / rise;
}

/** Solve it with no step longer than `maxStep`, and hold every point against the formula. */
export async function compare(ohms: number, maxStep: number): Promise<Comparison> {
	await ensureEngine();
	const { netlist, errors } = compileSchematic(checkCircuit(ohms));
	if (!netlist) throw new Error(errors.join(' '));
	const began = performance.now();
	const run = new LiveRun(netlist, maxStep);
	try {
		const chunk = run.advance(SPAN);
		const ms = performance.now() - began;
		const parts = (netlist as { components: Array<{ name: string; a: string; waveform: { rise: number } }> }).components;
		const out = parts.find((part) => part.name === 'C1')!;
		const source = parts.find((part) => part.name === 'V1')!;
		const { time } = chunk;
		const engine = chunk.signalsByIndex[run.unknownNames.indexOf(`v(${out.a})`)];
		const formula = Float64Array.from(time, rlcStep(ohms, source.waveform.rise));
		let worst = 0;
		let worstAt = 0;
		const peak = { engine: 0, formula: 0 };
		for (let i = 0; i < time.length; i++) {
			const gap = Math.abs(engine[i] - formula[i]);
			if (gap > worst) [worst, worstAt] = [gap, time[i]];
			peak.engine = Math.max(peak.engine, engine[i]);
			peak.formula = Math.max(peak.formula, formula[i]);
		}
		return { time, engine, formula, worst, worstAt, peak, steps: time.length, ms };
	} finally {
		run.free();
	}
}
