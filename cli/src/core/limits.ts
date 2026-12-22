/** Limits: what the readings of a run are held to, and whether they kept to it. */

import { z } from 'zod';
import type { AcAnswer } from './ac';
import { readQuantity, SHARE } from './catalog';
import type { DcAnswer } from './dc';
import { Refusal, type Fault } from './faults';
import { Value, type Analysis } from './language';
import type { Signal } from './signals';
import type { TransientAnswer } from './transient';

type Level = number | string;

/**
 * What can be held to a limit, and what it is in. `level` is the unit of the
 * signal. Where an analysis is not listed, it has no such number.
 */
const MEASURES = {
	min: { transient: 'level', dc: 'level' },
	max: { transient: 'level', dc: 'level' },
	average: { transient: 'level' },
	rms: { transient: 'level' },
	peak_to_peak: { transient: 'level' },
	frequency_hz: { transient: 'Hz' },
	duty: { transient: SHARE },
	rise_time_s: { transient: 's' },
	overshoot: { transient: SHARE },
	on_fraction: { transient: SHARE },
	gain_db: { ac: 'dB' },
	phase_deg: { ac: '°' },
	corner_hz: { ac: 'Hz' },
	peak_hz: { ac: 'Hz' }
} as const satisfies Record<string, Partial<Record<Analysis, string>>>;

type Measure = keyof typeof MEASURES;

export const LimitShape = z.strictObject({
	signal: z.string().max(200).describe('As in signals. For on_fraction, an LED: "D1"'),
	measure: z
		.enum(Object.keys(MEASURES) as [Measure, ...Measure[]])
		.optional()
		.describe('Left out: the level at the time in at, or without at the level all through the run. duty, overshoot and on_fraction are parts of 1. For corner_hz, one corner from min to max is enough'),
	at: Value.optional().describe('One time, frequency or source value: for a level, gain_db or phase_deg only'),
	min: Value.optional(),
	max: Value.optional(),
	is: z.enum(['low', 'high']).optional().describe('For a logic signal')
});

export interface Limit {
	signal: string;
	/** None for the level itself. */
	measure?: Measure;
	at?: number;
	min?: number;
	max?: number;
	is?: string;
}

export interface Verdict {
	signal: string;
	measure?: string;
	at?: number;
	/** What it was. Of a level all through the run, the end of it that is furthest out. */
	value?: Level;
	passed: boolean;
	/** Why there is no value. */
	reason?: string;
}

/** One limit as it was written, with `at` read already. */
export function readLimit(
	{ signal, measure, min, max, is }: z.infer<typeof LimitShape>,
	at: number | undefined,
	analysis: Analysis,
	place: string,
	faults: Fault[]
): Limit | null {
	const known = faults.length;
	const units: Partial<Record<Analysis, string>> | undefined = measure && MEASURES[measure];
	if (units && units[analysis] === undefined) {
		const valid = Object.entries(MEASURES).flatMap(([name, unit]) => (analysis in unit ? [name] : []));
		faults.push({ code: 'not_for_analysis', at: `${place}.measure`, message: `${analysis} does not measure ${measure}.`, valid });
	}
	if (!measure && analysis === 'ac') {
		faults.push({ code: 'missing_field', at: `${place}.measure`, message: 'measure is required for ac.', valid: ['gain_db', 'phase_deg', 'corner_hz', 'peak_hz'] });
	}
	if (measure === 'phase_deg' && at === undefined) {
		faults.push({ code: 'missing_field', at: `${place}.at`, message: 'Say at which frequency.' });
	}
	if (measure && measure !== 'gain_db' && measure !== 'phase_deg' && at !== undefined) {
		faults.push({ code: 'one_of', at: `${place}.at`, message: `${measure} is of the whole run. Leave out at, and give min and max.${analysis === 'ac' ? '' : ' Or leave out measure for the level at that time.'}` });
	}
	if (min === undefined && max === undefined && is === undefined) {
		faults.push({ code: 'missing_field', at: place, message: 'Give min, max or both. For a logic signal, give is.' });
	}
	if (is !== undefined && (measure || min !== undefined || max !== undefined)) {
		faults.push({ code: 'one_of', at: `${place}.is`, message: 'is stands alone, without measure, min or max.' });
	}
	const own = units?.[analysis] ?? 'level';
	const unit = own === 'level' ? (/^\s*i\s*\(/i.test(signal) ? 'A' : 'V') : own;
	const end = (value: Level | undefined, name: string) =>
		value === undefined ? undefined : (readQuantity(value, unit, `${place}.${name}`, faults) ?? undefined);
	const [low, high] = [end(min, 'min'), end(max, 'max')];
	if (low !== undefined && high !== undefined && low > high) {
		faults.push({ code: 'out_of_range', at: `${place}.min`, message: 'It is above max.' });
	}
	if (faults.length > known) return null;
	return { signal, measure, at, min: low, max: high, is };
}

/** Refuse a level in volts of a logic signal, and low or high of a voltage: held to those, neither ever passes. */
export function mustFit(limits: readonly Limit[], signals: readonly Signal[]): void {
	const faults = limits.flatMap(({ signal, measure, is }, i): Fault[] => {
		const kind = signals.find(({ text }) => text === signal)?.kind;
		if (!kind || measure || (kind === 'logic') === (is !== undefined)) return [];
		const message = kind === 'logic' ? `${signal} is a logic level. Give is: low or high.` : `${signal} is a ${kind}, and not a logic level. Give min, max or both.`;
		return [{ code: 'one_of', at: `limits.${i}`, message }];
	});
	if (faults.length > 0) throw new Refusal(faults);
}

type Answer = TransientAnswer | AcAnswer | DcAnswer;

/** An answer, with what became of its limits where it had any. */
export type Held<T extends Answer> = T & { limits?: { passed: boolean; results: Verdict[] } };

export const held = <T extends Answer>(answer: T, limits: readonly Limit[]): Held<T> =>
	limits.length > 0 ? { ...answer, limits: judge(limits, answer) } : answer;

/** Whether a run kept to its limits. One that did not get to its end did not. */
function judge(limits: readonly Limit[], answer: Answer): { passed: boolean; results: Verdict[] } {
	const results = limits.map((limit): Verdict => {
		const { signal, measure, at } = limit;
		const found = valuesOf(limit, answer);
		const verdict = { signal, ...(measure ? { measure } : {}), ...(at !== undefined ? { at } : {}) };
		if (typeof found === 'string') return { ...verdict, passed: false, reason: found };
		const out = found.map((value) => excess(limit, value));
		// A filter may have several corners, and one where it was asked for is enough. Of a level, both ends count.
		const chosen = measure === 'corner_hz' ? out.indexOf(Math.min(...out)) : out.indexOf(Math.max(...out));
		return { ...verdict, value: found[chosen], passed: out[chosen] === 0 };
	});
	const whole = !('partial' in answer && answer.partial);
	return { passed: whole && results.every(({ passed }) => passed), results };
}

/** How far outside its limit a value is. */
function excess({ min, max, is }: Limit, value: Level): number {
	if (is !== undefined || typeof value !== 'number') return value === is ? 0 : Infinity;
	return Math.max((min ?? -Infinity) - value, value - (max ?? Infinity), 0);
}

/** The numbers a limit is about, or why there are none. */
function valuesOf({ signal, measure, at }: Limit, answer: Answer): Level[] | string {
	const some = (value: Level | undefined, otherwise: string) => (value === undefined ? otherwise : [value]);
	if (answer.analysis === 'ac') {
		const reading = answer.signals[signal];
		const point = reading.at?.find(({ frequency_hz }) => frequency_hz === at);
		if (measure === 'phase_deg') return some(point?.phase_deg, 'It was not read there.');
		if (measure === 'corner_hz') return reading.corners_hz.length > 0 ? reading.corners_hz : 'It has no -3 dB corner in the sweep.';
		return [measure === 'peak_hz' ? reading.peak.frequency_hz : (point?.gain_db ?? reading.peak.gain_db)];
	}
	if (measure === 'on_fraction') {
		return some(answer.analysis === 'transient' ? answer.leds?.[signal]?.on_fraction : undefined, 'It was not measured.');
	}
	if (at !== undefined) {
		const point =
			answer.analysis === 'dc'
				? answer.signals[signal].at?.find(({ input }) => input === at)
				: answer.signals[signal].at?.find(({ time_s }) => time_s === at);
		return some(point?.value, 'The run stopped before that.');
	}
	const reading: Partial<Record<Measure | 'final', Level>> = answer.signals[signal];
	if (measure) return some(reading[measure], `It has no ${measure}.`);
	if (reading.final !== undefined) return [reading.final];
	return reading.min === undefined || reading.max === undefined ? 'It was not measured.' : [reading.min, reading.max];
}
