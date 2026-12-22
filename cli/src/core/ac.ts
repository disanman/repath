/** Sweeps in frequency: the gain and phase of each signal, its peak and its corners. */

import { runFrequencySweep } from '$lib/engine';
import { valueAt } from '$lib/measure';
import { withoutInitialConditions } from '$lib/schematic/netlist';
import type { Circuit } from './circuit';
import { refuse, Refusal, type Fault } from './faults';
import { held, type Held } from './limits';
import { quantity, readWanted, type Asked } from './question';
import { failed, mustCompile, readSignals, round } from './signals';

/** Points to a decade: enough for a corner to be read to a fraction of a percent. */
const PER_DECADE = 100;
/** Decades in a sweep, end to end. */
const DECADES = 12;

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

/** Sweep the circuit in frequency. */
export async function simulateAc(circuit: Circuit, asked: Asked): Promise<Held<AcAnswer>> {
	mustCompile(circuit);
	const faults: Fault[] = [];
	const start = quantity(asked, 'ac_start', 'Hz', faults) ?? circuit.settings.acStart;
	const stop = quantity(asked, 'ac_stop', 'Hz', faults) ?? circuit.settings.acStop;
	if (!(start > 0)) faults.push({ code: 'out_of_range', at: 'ac_start', message: 'It has to be above zero.' });
	if (!(stop > start)) faults.push({ code: 'out_of_range', at: 'ac_stop', message: 'It has to be above ac_start.' });
	else if (Math.log10(stop / start) > DECADES) {
		faults.push({ code: 'out_of_range', at: 'ac_stop', message: `A sweep is at most ${DECADES} decades.` });
	}
	const wanted = readWanted(circuit, asked, 'ac', { unit: 'Hz', ends: [start, stop] }, faults);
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
	const signals = readSignals(circuit, wanted.signals);
	const odd = signals.find((signal) => signal.kind !== 'voltage');
	if (odd) refuse({ code: 'unknown_signal', at: wanted.signals.get(odd.text) ?? 'signals', message: `An ac sweep reads voltages, not ${odd.text}.` });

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
			...(wanted.at.length > 0
				? {
						at: wanted.at.map((f) => ({
							frequency_hz: f,
							gain_db: round(valueAt(logs, db, Math.log10(f))),
							phase_deg: round(valueAt(logs, phase, Math.log10(f)))
						}))
					}
				: {})
		};
	}
	return held<AcAnswer>({ analysis: 'ac', from_hz: start, to_hz: stop, signals: readings }, wanted.limits);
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
