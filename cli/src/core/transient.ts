/** Runs in time: levels, averages, frequencies, what lit, what was printed, what burned out. */

import { LiveRun, type Burst, type DigitalTransition, type LogicState, type PartFailure } from '$lib/engine';
import { measure, measureBurst, measureLogic, valueAt } from '$lib/measure';
import { unsimulatedMessage } from '$lib/schematic/chips-mcu';
import { partOf } from '$lib/schematic/culprits';
import type { Instance } from '$lib/schematic/model';
import { appendSerial } from '$lib/serial-log';
import { formatWithUnit } from '$lib/units';
import { planActions } from './actions';
import type { Circuit } from './circuit';
import { choices, Refusal, type Fault } from './faults';
import { held, mustFit, type Held } from './limits';
import { quantity, readWanted, SIGNAL_LIMIT, type Asked } from './question';
import { failed, mustCompile, readSignals, round, ZERO, type Signal } from './signals';

/** Points kept of a run, which with sixteen signals is what fits in memory with room to spare. */
const POINT_LIMIT = 2e6;
/** Solver steps between two looks at the clock: some milliseconds of work. */
const SLICE = 2000;

export interface Reading {
	unit: 'V' | 'A' | 'logic';
	min?: number;
	max?: number;
	average?: number;
	rms?: number;
	peak_to_peak?: number;
	frequency_hz?: number;
	/** Fraction of a cycle spent high. */
	duty?: number;
	rise_time_s?: number;
	overshoot?: number;
	/** The level at the end, for a logic signal. */
	final?: LogicState;
	at?: Array<{ time_s: number; value: number | LogicState }>;
}

export interface LedReading {
	max_a: number;
	average_a: number;
	on_fraction: number;
	frequency_hz?: number;
}

export interface ChipReport {
	/** What it printed, the end of it if that was long. */
	serial?: string;
	serial_bytes?: number;
	/** What it used that is not simulated, or that did not answer. */
	notices?: string[];
	/** Why its processor stopped. */
	stopped?: { reason: string; time_s: number };
}

export interface TransientAnswer {
	analysis: 'transient';
	/** Seconds simulated. */
	simulated_s: number;
	/** Set when the run was stopped before its end: how far it was meant to go, and why it stopped. */
	partial?: { wanted_s: number; reason: string };
	measured_from_s: number;
	signals: Record<string, Reading>;
	leds?: Record<string, LedReading>;
	burned_out?: Array<{ part: string; time_s: number; peak_a: number; rated_a: number }>;
	/** What each program had to say, for those that said something. */
	chips?: Record<string, ChipReport>;
}

/** Asked between slices of a run: why it should stop, or null to go on. */
export type Stop = () => string | null;

/** Run the circuit in time. The engine has to be loaded. */
export function simulateTransient(circuit: Circuit, asked: Asked, shouldStop: Stop = () => null): Held<TransientAnswer> {
	mustCompile(circuit);
	const faults: Fault[] = [];
	const stop = quantity(asked, 'stop', 's', faults) ?? circuit.opened.stopTime;
	const from = quantity(asked, 'from', 's', faults) ?? 0;
	const step = quantity(asked, 'max_step', 's', faults) ?? stepFor(circuit, stop);
	if (!(stop > 0)) faults.push({ code: 'out_of_range', at: 'stop', message: 'It has to be above zero.' });
	else if (!(from >= 0 && from < stop)) {
		faults.push({ code: 'out_of_range', at: 'from', message: `It has to be from 0 to before the end, ${formatWithUnit(stop, 's')}.` });
	}
	if (!(step > 0)) faults.push({ code: 'out_of_range', at: 'max_step', message: 'It has to be above zero.' });
	const wanted = readWanted(circuit, asked, 'transient', { unit: 's', ends: [0, stop] }, faults);
	const leds = circuit.parts.filter((part) => part.kind === 'led').slice(0, SIGNAL_LIMIT);
	wanted.limits.forEach(({ measure: of, signal }, i) => {
		if (of !== 'on_fraction' || leds.some((led) => led.name === signal)) return;
		const names = leds.map((led) => led.name);
		faults.push({ code: 'unknown_part', at: `limits.${i}.signal`, message: `There is no LED ${signal}.`, ...choices(signal, names) });
	});
	const works = planActions(circuit, asked.actions ?? [], stop, faults);
	if (faults.length > 0) throw new Refusal(faults);
	const signals = readSignals(circuit, wanted.signals);
	mustFit(wanted.limits, signals);

	let run: LiveRun;
	try {
		run = new LiveRun(circuit.compiled.netlist, step);
	} catch (cause) {
		return failed(circuit, cause);
	}
	try {
		run.setFrameBudget(SLICE);
		if (!works.every((work) => work(run))) throw new Error('The engine refused an action.');
		const trace = new Trace(run, signals, leds);
		const reason = follow(circuit, run, trace, stop, shouldStop);
		const reached = Math.min(run.time, stop);
		const start = from < reached ? from : 0;
		const window = trace.window(start, reached, wanted.at);
		const readings = Object.fromEntries(signals.map((signal) => [signal.text, window.read(signal)]));
		const lit = Object.fromEntries(leds.flatMap((led) => (window.led(led.name) ? [[led.name, window.led(led.name)!]] : [])));
		const chips = chipReports(circuit, run);
		return held<TransientAnswer>({
			analysis: 'transient',
			simulated_s: round(reached),
			...(reason ? { partial: { wanted_s: stop, reason } } : {}),
			measured_from_s: start,
			signals: readings,
			...(leds.length > 0 ? { leds: lit } : {}),
			...(trace.failures.length > 0
				? {
						burned_out: trace.failures.map((failure) => ({
							part: partOf(failure.name, circuit.opened.schematic.instances)?.name ?? failure.name,
							time_s: round(failure.time),
							peak_a: round(failure.peak),
							rated_a: failure.rated
						}))
					}
				: {}),
			...(Object.keys(chips).length > 0 ? { chips } : {})
		}, wanted.limits);
	} finally {
		run.free();
	}
}

/** The step ceiling: fine enough to follow the fastest source, and a thousandth of the run. */
function stepFor(circuit: Circuit, stop: number): number {
	const periods = circuit.parts
		.filter((part) => (part.kind === 'vsource' || part.kind === 'isource') && part.params.waveform !== 'dc')
		.map((part) => 1 / Number(part.params.frequency))
		.filter((period) => period > 0 && Number.isFinite(period));
	return Math.min(stop / 1000, ...periods.map((period) => period / 50));
}

/** Carry the run to its end, or as far as it gets: then why it stopped there. */
function follow(circuit: Circuit, run: LiveRun, trace: Trace, stop: number, shouldStop: Stop): string | null {
	const end = stop * (1 - 1e-12);
	while (run.time < end) {
		const was = run.time;
		try {
			trace.take(run.advance(stop));
		} catch (cause) {
			failed(circuit, cause);
		}
		if (run.time >= end) break;
		if (run.time === was) return 'The solver stopped making progress.';
		// Asked after a slice and not before: an answer about no time at all is no answer.
		const reason = shouldStop() ?? (trace.length >= POINT_LIMIT ? `It reached ${POINT_LIMIT} points.` : null);
		if (reason) return reason;
	}
	return null;
}

/** What is kept of a run. Only what was asked for: a long one has far more. */
class Trace {
	readonly failures: PartFailure[] = [];
	private readonly time: number[] = [];
	private readonly nodes = new Map<number, number[]>();
	private readonly currents = new Map<number, number[]>();
	private readonly nets = new Map<number, { list: DigitalTransition[]; bursts: Burst[] }>();

	constructor(
		private readonly run: LiveRun,
		signals: readonly Signal[],
		leds: readonly Instance[]
	) {
		for (const led of leds) this.currents.set(this.element(led.name), []);
		for (const signal of signals) {
			if (signal.kind === 'current') this.currents.set(this.element(signal.part), []);
			else if (signal.kind === 'logic') this.nets.set(this.net(signal.net), { list: [], bursts: [] });
			else for (const node of [signal.plus, signal.minus]) if (node !== null && node !== ZERO) this.nodes.set(this.node(node), []);
		}
		this.take(run.first);
	}

	get length(): number {
		return this.time.length;
	}

	take(chunk: LiveRun['first']): void {
		for (const t of chunk.time) this.time.push(t);
		for (const [i, kept] of this.nodes) for (const v of chunk.signalsByIndex[i] ?? []) kept.push(v);
		for (const [i, kept] of this.currents) for (const v of chunk.currents[i] ?? []) kept.push(v);
		for (const [i, kept] of this.nets) {
			kept.list.push(...(chunk.digital[i] ?? []));
			kept.bursts.push(...(chunk.bursts[i] ?? []));
		}
		this.failures.push(...chunk.failures);
	}

	/** The part of the run to measure, and the instants to read. */
	window(from: number, to: number, at: readonly number[]) {
		const axis = Float64Array.from(this.time);
		const first = Math.max(axis.findIndex((t) => t >= from), 0);
		const window = axis.subarray(first);
		const asked = at.filter((t) => t <= to);
		const node = (name: string) =>
			name === ZERO ? new Float64Array(axis.length) : Float64Array.from(this.nodes.get(this.node(name)) ?? []);
		const current = (name: string) => Float64Array.from(this.currents.get(this.element(name)) ?? []);

		const analog = (samples: Float64Array, unit: 'V' | 'A'): Reading => {
			const m = measure(window, samples.subarray(first));
			// Rounding error about a steady level is not a waveform.
			const alive = m !== null && m.peakToPeak > 1e-9 && m.peakToPeak > 1e-4 * Math.max(Math.abs(m.min), Math.abs(m.max));
			return {
				unit,
				...(m
					? {
							min: round(m.min),
							max: round(m.max),
							average: round(m.mean),
							rms: round(m.rms),
							peak_to_peak: round(m.peakToPeak)
						}
					: {}),
				...(alive && m.frequency !== null && m.steady ? { frequency_hz: round(m.frequency), duty: round(m.duty ?? 0) } : {}),
				...(alive && m.riseTime !== null && m.frequency === null ? { rise_time_s: round(m.riseTime) } : {}),
				// Past where a pulse came from, rather than where a step got to, it is a number about nothing.
				...(alive && m.overshoot && m.overshoot < MOST_OVERSHOOT ? { overshoot: round(m.overshoot) } : {}),
				...(asked.length > 0 ? { at: asked.map((t) => ({ time_s: t, value: round(valueAt(axis, samples, t)) })) } : {})
			};
		};
		return {
			read: (signal: Signal): Reading => {
				if (signal.kind === 'current') return analog(current(signal.part), 'A');
				if (signal.kind === 'logic') return readLogic(this.nets.get(this.net(signal.net))!, from, to, asked);
				const plus = node(signal.plus);
				const minus = signal.minus === null ? null : node(signal.minus);
				return analog(minus ? plus.map((v, i) => v - minus[i]) : plus, 'V');
			},
			led: (name: string): LedReading | null => {
				const samples = current(name).subarray(first);
				const m = measure(window, samples);
				if (!m) return null;
				const on = measure(window, samples.map((amps) => (amps > LIT ? 1 : 0)))!;
				return {
					max_a: round(m.max),
					average_a: round(m.mean),
					on_fraction: round(on.mean),
					// Of the current itself: an edge can cross the level of light twice, and would count as a blink more.
					...(on.mean > 0 && on.mean < 1 && m.frequency !== null && m.steady ? { frequency_hz: round(m.frequency) } : {})
				};
			}
		};
	}

	private node = (name: string) => this.run.unknownNames.indexOf(`v(${name})`);
	private element = (name: string) => this.run.elementNames.indexOf(name);
	private net = (name: string) => this.run.netNames.indexOf(name);
}

/** The most of what a program printed that is passed on: an agent reads all of it, and pays for it. */
const SERIAL_LIMIT = 1500;

function chipReports(circuit: Circuit, run: LiveRun): Record<string, ChipReport> {
	const reports: Record<string, ChipReport> = {};
	for (const { name, params } of circuit.parts) {
		const state = 'firmware' in params ? run.mcuState(name, 0) : null;
		if (!state) continue;
		const { serial, sent, notices, fault } = state;
		const report: ChipReport = {
			...(sent > 0 ? { serial: appendSerial('', serial.map(({ byte }) => byte)).slice(-SERIAL_LIMIT), serial_bytes: sent } : {}),
			...(notices.length > 0 ? { notices: notices.map(({ peripheral }) => unsimulatedMessage(peripheral)) } : {}),
			...(fault ? { stopped: { reason: fault.message, time_s: round(fault.time) } } : {})
		};
		if (Object.keys(report).length > 0) reports[name] = report;
	}
	return reports;
}

/** The largest overshoot that is still one, as a part of the step. */
const MOST_OVERSHOOT = 10;

/** The current an indicator LED can be seen at. */
const LIT = 5e-4;

function readLogic(
	{ list, bursts }: { list: DigitalTransition[]; bursts: Burst[] },
	from: number,
	to: number,
	asked: number[]
): Reading {
	const levelAt = (t: number): LogicState => {
		// The edges of a burst are counted, not kept.
		if (bursts.some((b) => t >= b.from && t < b.to)) return 'unknown';
		let level: LogicState = 'unknown';
		for (const event of list) {
			if (event.time > t) break;
			level = event.state;
		}
		return level;
	};
	const inside = list.filter((event) => event.time >= from);
	const burst = bursts.filter((b) => b.to > from).sort((a, b) => b.edges - a.edges)[0];
	const m = (burst && measureBurst(burst)) ?? measureLogic(inside, levelAt(from));
	return {
		unit: 'logic',
		...(m?.steady ? { frequency_hz: round(m.frequency), duty: round(m.duty) } : {}),
		final: levelAt(to),
		...(asked.length > 0 ? { at: asked.map((t) => ({ time_s: t, value: levelAt(t) })) } : {})
	};
}
