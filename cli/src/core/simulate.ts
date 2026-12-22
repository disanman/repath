/**
 * Running a circuit and answering questions about the run: levels, averages,
 * frequencies, what burned out. Never the samples themselves, which are the
 * wrong thing to read.
 */

import { currentCandidates } from '$lib/dc-sweep';
import {
	EngineError,
	LiveRun,
	runFrequencySweep,
	type Burst,
	type DigitalTransition,
	type LogicState,
	type PartFailure
} from '$lib/engine';
import { measure, measureBurst, measureLogic, valueAt } from '$lib/measure';
import { locateFailure, partOf } from '$lib/schematic/culprits';
import { withoutInitialConditions } from '$lib/schematic/netlist';
import { formatWithUnit } from '$lib/units';
import { unsimulatedMessage } from '$lib/schematic/chips-mcu';
import { appendSerial } from '$lib/serial-log';
import { netCalled, probesOf, type Circuit } from './circuit';
import { quoted } from './catalog';
import { choices, refuse, Refusal, type Fault } from './faults';
import { GROUND } from './wiring';

export const SIGNAL_LIMIT = 16;
export const TIMES_LIMIT = 50;
/** Points kept of a run, which with sixteen signals is what fits in memory with room to spare. */
const POINT_LIMIT = 2e6;
/** Solver steps between two looks at the clock: some milliseconds of work. */
const SLICE = 2000;

export interface Question {
	/** `V(net)`, `V(a,b)`, `I(part)`, or a bare net or pin. */
	signals?: string[];
	/** Instants to read every signal at, in seconds; frequencies in hertz for an ac sweep. */
	at?: number[];
	/** Seconds to simulate; the circuit's own when left out. */
	stop?: number;
	/** Measure from here on, so that a start-up does not count. */
	from?: number;
	/** The longest step, in seconds. */
	maxStep?: number;
	acStart?: number;
	acStop?: number;
}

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

export interface TransientAnswer {
	analysis: 'transient';
	/** Seconds simulated. */
	simulated_s: number;
	/** Set when the run was stopped before its end: how far it was meant to go, and why it stopped. */
	partial?: { wanted_s: number; reason: string };
	measured_from_s: number;
	signals: Record<string, Reading>;
	leds?: Record<string, { max_a: number; average_a: number; on_fraction: number; frequency_hz?: number }>;
	burned_out?: Array<{ part: string; time_s: number; peak_a: number; rated_a: number }>;
	/** What each program had to say, for those that said something. */
	chips?: Record<string, ChipReport>;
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

export interface AcReading {
	unit: 'V';
	peak: { frequency_hz: number; gain_db: number };
	/** Where the gain is 3 dB below its peak. */
	corners_hz: number[];
	at?: Array<{ frequency_hz: number; gain_db: number; phase_deg: number }>;
}

export interface AcAnswer {
	analysis: 'ac';
	from_hz: number;
	to_hz: number;
	signals: Record<string, AcReading>;
}

/** Asked between slices of a run: why it should stop, or null to go on. */
export type Stop = () => string | null;

// -- what is asked for ------------------------------------------------------

type Signal =
	| { text: string; kind: 'voltage'; plus: string; minus: string | null }
	| { text: string; kind: 'logic'; net: string }
	| { text: string; kind: 'current'; part: string };

/** The signals asked for, or those the circuit watches, or its named nets. */
function readSignals(circuit: Circuit, asked: string[] | undefined): Signal[] {
	const { compiled, nets, opened } = circuit;
	const faults: Fault[] = [];
	const watched = probesOf(circuit).map(({ net }) => net);
	const named = nets.filter((net) => net.named && net.name !== GROUND).map((net) => net.name);
	const wanted = asked?.length ? asked : (watched.length > 0 ? watched : named).slice(0, 8);
	if (wanted.length === 0) {
		refuse({
			code: 'nothing_to_measure',
			at: 'signals',
			message: 'No net has a name, so say what to measure.',
			valid: [
				...nets.filter((net) => net.name !== GROUND && net.pins.length > 1).map((net) => `V(${net.name})`),
				...currentCandidates(opened.schematic, compiled.netlist).map((part) => `I(${part.name})`)
			].slice(0, 20)
		});
	}
	if (wanted.length > SIGNAL_LIMIT) {
		refuse({ code: 'too_many', at: 'signals', message: `At most ${SIGNAL_LIMIT} signals at a time.` });
	}

	const signals: Signal[] = [];
	const analogOf = (text: string, at: string): { analog?: string; digital?: string } | null => {
		const net = netCalled(nets, text.trim());
		if (net) {
			if (net.name === GROUND) return { analog: 'gnd' };
			const names = compiled.names.get(net.indices[0]);
			if (names?.analog || names?.digital) return names;
			faults.push({ code: 'unknown_signal', at, message: `Nothing drives or loads ${text}, so it has no level.` });
			return null;
		}
		faults.push({
			code: 'unknown_signal',
			at,
			message: `There is no net or pin ${quoted(text.trim())}.`,
			...choices(text.trim(), nets.flatMap((n) => (n.named ? [n.name] : n.pins.length > 1 ? n.pins : [])))
		});
		return null;
	};
	wanted.forEach((text, i) => {
		const at = `signals.${i}`;
		const call = /^\s*([a-z]+)\s*\(([^()]*)\)\s*$/i.exec(text);
		const letter = call?.[1].toUpperCase();
		if (letter === 'I') {
			const candidates = currentCandidates(opened.schematic, compiled.netlist).map((part) => part.name);
			const part = call![2].trim();
			if (candidates.includes(part)) signals.push({ text, kind: 'current', part });
			else {
				faults.push({
					code: 'unknown_signal',
					at,
					message: `There is no current ${quoted(`I(${part})`)} to read. Name a part with two pins.`,
					...choices(part, candidates)
				});
			}
			return;
		}
		if ((call && letter !== 'V') || (!call && /[()]/.test(text))) {
			faults.push({
				code: 'unknown_signal',
				at,
				message: `${quoted(text)} is not a signal. Use V(net), V(R1.a), V(a,b) or I(R1).`
			});
			return;
		}
		const [plus, minus, ...rest] = (call ? call[2] : text).split(',');
		if (rest.length > 0) {
			faults.push({ code: 'unknown_signal', at, message: `V() takes one or two nets, not ${rest.length + 2}.` });
			return;
		}
		const [a, b] = [analogOf(plus, at), minus === undefined ? null : analogOf(minus, at)];
		if (!a || (minus !== undefined && !b)) return;
		if (minus === undefined && !a.analog) signals.push({ text, kind: 'logic', net: a.digital! });
		else if (!a.analog || (b && !b.analog)) {
			faults.push({ code: 'unknown_signal', at, message: `${text} is between logic nets, which have levels and no voltage.` });
		} else signals.push({ text, kind: 'voltage', plus: a.analog, minus: b?.analog ?? null });
	});
	if (faults.length > 0) throw new Refusal(faults);
	return signals;
}

/** A circuit that cannot be compiled is not run. */
function mustCompile(circuit: Circuit): void {
	const errors = circuit.checks.filter((check) => check.level === 'error');
	if (errors.length > 0) throw new Refusal(errors.map(({ message }) => ({ code: 'cannot_run', message })));
}

/** The engine's failure in the circuit's own names. */
function failed(circuit: Circuit, cause: unknown): never {
	if (!(cause instanceof EngineError)) throw cause;
	const { failure } = cause;
	if (!failure) return refuse({ code: 'cannot_run', message: cause.message });
	const located = locateFailure(failure, circuit.compiled, circuit.opened.schematic);
	return refuse({
		code: 'solve_failed',
		message: located.message,
		...(located.partNames.length > 0 ? { at: located.partNames.join(', ') } : {})
	});
}

/** Six figures: more than the models are good for, and no noise after them. */
const round = (value: number) => (value === 0 ? 0 : Number(value.toPrecision(6)));

// -- in time ----------------------------------------------------------------

/** The step ceiling: fine enough to follow the fastest source, and a thousandth of the run. */
function stepFor(circuit: Circuit, stop: number): number {
	const periods = circuit.parts
		.filter((part) => (part.kind === 'vsource' || part.kind === 'isource') && part.params.waveform !== 'dc')
		.map((part) => 1 / Number(part.params.frequency))
		.filter((period) => period > 0 && Number.isFinite(period));
	return Math.min(stop / 1000, ...periods.map((period) => period / 50));
}

/** Run the circuit in time. The engine has to be loaded. */
export function simulateTransient(circuit: Circuit, question: Question, shouldStop: Stop = () => null): TransientAnswer {
	mustCompile(circuit);
	const stop = question.stop ?? circuit.opened.stopTime;
	const from = question.from ?? 0;
	const times = question.at ?? [];
	const faults: Fault[] = [];
	if (!(stop > 0)) faults.push({ code: 'out_of_range', at: 'stop', message: 'It has to be above zero.' });
	if (!(from >= 0 && from < stop)) {
		faults.push({ code: 'out_of_range', at: 'from', message: `It has to be from 0 to before the end, ${formatWithUnit(stop, 's')}.` });
	}
	times.forEach((time, i) => {
		if (time >= 0 && time <= stop) return;
		faults.push({ code: 'out_of_range', at: `at.${i}`, message: `The run is from 0 to ${formatWithUnit(stop, 's')}.` });
	});
	if (times.length > TIMES_LIMIT) faults.push({ code: 'too_many', at: 'at', message: `At most ${TIMES_LIMIT} times.` });
	if (question.maxStep !== undefined && !(question.maxStep > 0)) {
		faults.push({ code: 'out_of_range', at: 'max_step', message: 'It has to be above zero.' });
	}
	if (faults.length > 0) throw new Refusal(faults);
	const signals = readSignals(circuit, question.signals);
	const leds = circuit.parts.filter((part) => part.kind === 'led').slice(0, SIGNAL_LIMIT);

	let run: LiveRun;
	try {
		run = new LiveRun(circuit.compiled.netlist, question.maxStep ?? stepFor(circuit, stop));
	} catch (cause) {
		return failed(circuit, cause);
	}
	try {
		run.setFrameBudget(SLICE);
		const unknown = (node: string) => run.unknownNames.indexOf(`v(${node})`);
		const element = (name: string) => run.elementNames.indexOf(name);
		// Only what was asked for is kept: a long run has far more.
		const nodes = new Set<number>();
		const elements = new Set<number>(leds.map((led) => element(led.name)));
		const lanes = new Set<number>();
		for (const signal of signals) {
			if (signal.kind === 'current') elements.add(element(signal.part));
			else if (signal.kind === 'logic') lanes.add(run.netNames.indexOf(signal.net));
			else for (const node of [signal.plus, signal.minus]) if (node !== null && node !== 'gnd') nodes.add(unknown(node));
		}
		const time: number[] = [];
		const columns = {
			nodes: new Map([...nodes].map((i) => [i, [] as number[]])),
			elements: new Map([...elements].map((i) => [i, [] as number[]]))
		};
		const events = new Map([...lanes].map((i) => [i, { list: [] as DigitalTransition[], bursts: [] as Burst[] }]));
		const failures: PartFailure[] = [];
		const take = (chunk: LiveRun['first']) => {
			for (const t of chunk.time) time.push(t);
			for (const [i, kept] of columns.nodes) for (const v of chunk.signalsByIndex[i] ?? []) kept.push(v);
			for (const [i, kept] of columns.elements) for (const v of chunk.currents[i] ?? []) kept.push(v);
			for (const [i, kept] of events) {
				kept.list.push(...(chunk.digital[i] ?? []));
				kept.bursts.push(...(chunk.bursts[i] ?? []));
			}
			failures.push(...chunk.failures);
		};
		take(run.first);

		let reason: string | null = null;
		const end = stop * (1 - 1e-12);
		while (run.time < end) {
			reason = shouldStop() ?? (time.length >= POINT_LIMIT ? `It reached ${POINT_LIMIT} points.` : null);
			if (reason) break;
			const was = run.time;
			try {
				take(run.advance(stop));
			} catch (cause) {
				failed(circuit, cause);
			}
			if (run.time === was && run.time < end) {
				reason = 'The solver stopped making progress.';
				break;
			}
		}

		const reached = Math.min(run.time, stop);
		const start = from < reached ? from : 0;
		const axis = Float64Array.from(time);
		const first = Math.max(axis.findIndex((t) => t >= start), 0);
		const window = axis.subarray(first);
		const column = (kept: number[] | undefined) => Float64Array.from(kept ?? []);
		const asked = times.filter((t) => t <= reached);

		const readAnalog = (samples: Float64Array, unit: 'V' | 'A'): Reading => {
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
				...(alive && m.frequency !== null ? { frequency_hz: round(m.frequency), duty: round(m.duty ?? 0) } : {}),
				...(alive && m.riseTime !== null && m.frequency === null ? { rise_time_s: round(m.riseTime) } : {}),
				...(alive && m.overshoot ? { overshoot: round(m.overshoot) } : {}),
				...(asked.length > 0
					? { at: asked.map((t) => ({ time_s: t, value: round(valueAt(axis, samples, t)) })) }
					: {})
			};
		};
		const nodeSamples = (node: string) =>
			node === 'gnd' ? new Float64Array(axis.length) : column(columns.nodes.get(unknown(node)));

		const readings: Record<string, Reading> = {};
		for (const signal of signals) {
			if (signal.kind === 'current') {
				readings[signal.text] = readAnalog(column(columns.elements.get(element(signal.part))), 'A');
			} else if (signal.kind === 'voltage') {
				const plus = nodeSamples(signal.plus);
				const minus = signal.minus === null ? null : nodeSamples(signal.minus);
				readings[signal.text] = readAnalog(minus ? plus.map((v, i) => v - minus[i]) : plus, 'V');
			} else readings[signal.text] = readLogic(events.get(run.netNames.indexOf(signal.net))!, start, reached, asked);
		}

		const lit: NonNullable<TransientAnswer['leds']> = {};
		for (const led of leds) {
			const samples = column(columns.elements.get(element(led.name))).subarray(first);
			const m = measure(window, samples);
			if (!m) continue;
			const on = measure(window, samples.map((amps) => (amps > LIT ? 1 : 0)))!;
			lit[led.name] = {
				max_a: round(m.max),
				average_a: round(m.mean),
				on_fraction: round(on.mean),
				// Of the current itself: an edge can cross the level of light twice, and would count as a blink more.
				...(on.mean > 0 && on.mean < 1 && m.frequency !== null ? { frequency_hz: round(m.frequency) } : {})
			};
		}

		const chips = chipReports(circuit, run);
		return {
			analysis: 'transient',
			simulated_s: round(reached),
			...(reason ? { partial: { wanted_s: stop, reason } } : {}),
			measured_from_s: start,
			signals: readings,
			...(leds.length > 0 ? { leds: lit } : {}),
			...(failures.length > 0
				? {
						burned_out: failures.map((failure) => ({
							part: partOf(failure.name, circuit.opened.schematic.instances)?.name ?? failure.name,
							time_s: round(failure.time),
							peak_a: round(failure.peak),
							rated_a: failure.rated
						}))
					}
				: {}),
			...(Object.keys(chips).length > 0 ? { chips } : {})
		};
	} finally {
		run.free();
	}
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
		...(m ? { frequency_hz: round(m.frequency), duty: round(m.duty) } : {}),
		final: levelAt(to),
		...(asked.length > 0 ? { at: asked.map((t) => ({ time_s: t, value: levelAt(t) })) } : {})
	};
}

// -- in frequency -----------------------------------------------------------

/** Points to a decade: enough for a corner to be read to a fraction of a percent. */
const PER_DECADE = 100;
/** Decades in a sweep, end to end. */
const DECADES = 12;

/** Sweep the circuit in frequency. */
export async function simulateAc(circuit: Circuit, question: Question): Promise<AcAnswer> {
	mustCompile(circuit);
	const start = question.acStart ?? circuit.settings.acStart;
	const stop = question.acStop ?? circuit.settings.acStop;
	const asked = question.at ?? [];
	const faults: Fault[] = [];
	if (!(start > 0)) faults.push({ code: 'out_of_range', at: 'ac_start', message: 'It has to be above zero.' });
	if (!(stop > start)) faults.push({ code: 'out_of_range', at: 'ac_stop', message: 'It has to be above ac_start.' });
	else if (Math.log10(stop / start) > DECADES) {
		faults.push({ code: 'out_of_range', at: 'ac_stop', message: `A sweep is at most ${DECADES} decades.` });
	}
	if (asked.length > TIMES_LIMIT) faults.push({ code: 'too_many', at: 'at', message: `At most ${TIMES_LIMIT} frequencies.` });
	asked.forEach((f, i) => {
		if (f >= start && f <= stop) return;
		const range = `${formatWithUnit(start, 'Hz')} to ${formatWithUnit(stop, 'Hz')}`;
		faults.push({ code: 'out_of_range', at: `at.${i}`, message: `The sweep is from ${range}.` });
	});
	const sources = circuit.parts.filter((part) => part.kind === 'vsource' || part.kind === 'isource');
	if (!sources.some((part) => Number(part.params.ac) > 0)) {
		faults.push({
			code: 'no_ac_source',
			message:
				sources.length > 0
					? `No source drives the sweep. Set the parameter ac of ${sources.map((part) => part.name).join(' or ')} to 1.`
					: 'No source drives the sweep. Add a vsource with the parameter ac at 1.'
		});
	}
	if (faults.length > 0) throw new Refusal(faults);
	const signals = readSignals(circuit, question.signals);
	const odd = signals.find((signal) => signal.kind !== 'voltage');
	if (odd) refuse({ code: 'unknown_signal', at: `signals.${signals.indexOf(odd)}`, message: `An ac sweep reads voltages, not ${odd.text}.` });

	// A charge a part starts with belongs to a run in time, as in the app.
	const netlist = withoutInitialConditions(circuit.compiled.netlist);
	const run = await runFrequencySweep(netlist, start, stop, PER_DECADE).catch((cause) => failed(circuit, cause));
	const { frequencies } = run;
	const logs = frequencies.map((f) => Math.log10(f));
	const phasor = (node: string) => {
		const i = run.unknownNames.indexOf(`v(${node})`);
		const zero = new Float64Array(frequencies.length);
		return i < 0 ? { magnitude: zero, phase: zero } : { magnitude: run.magnitude[i], phase: run.phase[i] };
	};
	const readings: Record<string, AcReading> = {};
	for (const signal of signals) {
		if (signal.kind !== 'voltage') continue;
		const plus = phasor(signal.plus);
		const { magnitude, phase } = signal.minus === null ? plus : difference(plus, phasor(signal.minus));
		const db = magnitude.map((m) => 20 * Math.log10(Math.max(m, 1e-15)));
		let top = 0;
		db.forEach((v, i) => {
			if (v > db[top]) top = i;
		});
		const corners: number[] = [];
		const line = db[top] - 10 * Math.log10(2);
		for (let i = 1; i < db.length; i++) {
			if (db[i - 1] > line === db[i] > line) continue;
			const part = (line - db[i - 1]) / (db[i] - db[i - 1]);
			corners.push(round(10 ** (logs[i - 1] + part * (logs[i] - logs[i - 1]))));
		}
		readings[signal.text] = {
			unit: 'V',
			peak: { frequency_hz: round(frequencies[top]), gain_db: round(db[top]) },
			corners_hz: corners.slice(0, 10),
			...(asked.length > 0
				? {
						at: asked.map((f) => ({
							frequency_hz: f,
							gain_db: round(valueAt(logs, db, Math.log10(f))),
							phase_deg: round(valueAt(logs, phase, Math.log10(f)))
						}))
					}
				: {})
		};
	}
	return { analysis: 'ac', from_hz: start, to_hz: stop, signals: readings };
}

interface Phasor {
	magnitude: Float64Array;
	phase: Float64Array;
}

function difference(a: Phasor, b: Phasor): Phasor {
	const magnitude = new Float64Array(a.magnitude.length);
	const phase = new Float64Array(a.magnitude.length);
	const turn = Math.PI / 180;
	for (let i = 0; i < magnitude.length; i++) {
		const re = a.magnitude[i] * Math.cos(a.phase[i] * turn) - b.magnitude[i] * Math.cos(b.phase[i] * turn);
		const im = a.magnitude[i] * Math.sin(a.phase[i] * turn) - b.magnitude[i] * Math.sin(b.phase[i] * turn);
		magnitude[i] = Math.hypot(re, im);
		phase[i] = Math.atan2(im, re) / turn;
		// Continuous, as the engine's own is, or halfway between −179° and 179° reads 0°.
		if (i > 0) phase[i] -= 360 * Math.round((phase[i] - phase[i - 1]) / 360);
	}
	return { magnitude, phase };
}
