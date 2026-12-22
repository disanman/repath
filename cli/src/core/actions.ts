/**
 * A hand on the circuit while it runs: buttons pressed, switches thrown, knobs
 * turned, each at its time.
 *
 * The engine takes them all before the run starts, and ends a step exactly on
 * each one, so the same list always gives the same run.
 */

import { z } from 'zod';
import type { LiveRun } from '$lib/engine';
import { liveChanges } from '$lib/retune';
import { contactControl, isScheduled, restingContact } from '$lib/schematic/contacts';
import { CONTACTS, OPERABLE, type Instance } from '$lib/schematic/model';
import { formatWithUnit } from '$lib/units';
import { readParam, readQuantity, type Params } from './catalog';
import { readCircuit, withParams, type Circuit } from './circuit';
import { choices, type Fault } from './faults';
import { Value } from './language';

export const ACTION_LIMIT = 50;

/** What a part worked by hand is told to be: moved, and at rest. */
const POSITIONS: Readonly<Record<string, readonly [on: string, off: string]>> = {
	pushbutton: ['pressed', 'released'],
	switch: ['closed', 'open'],
	spdt: ['closed', 'open'],
	toggle: ['high', 'low']
};

export const ActionShape = z.strictObject({
	at: Value.describe('When. Example: "100 ms"'),
	part: z.string().max(100),
	to: z
		.enum(['pressed', 'released', 'closed', 'open', 'high', 'low'])
		.optional()
		.describe('Push-button: pressed or released. Switch: closed or open. Logic toggle: high or low'),
	set: z
		.record(z.string(), Value)
		.optional()
		.describe('Or a new value. Example: {"position": "75%"} for a potentiometer, {"value": "3 V"} for a source'),
	for: Value.optional().describe('How long. Then it goes back. Left out, it stays')
});

type Action = z.infer<typeof ActionShape>;

/** An action at 0, as a part of the run. */
const AT_ONCE = 1e-9;

/** One thing for the engine to do to a run that has not started. False when it cannot. */
export type Work = (run: LiveRun) => boolean;

interface Move {
	at: number;
	part: Instance;
	place: string;
}

/** What a list of actions comes to, or faults for those that cannot be done. */
export function planActions(circuit: Circuit, actions: readonly Action[], stop: number, faults: Fault[]): Work[] {
	const thrown: Array<Move & { on: boolean; back: boolean }> = [];
	const turned: Array<Move & { params: Params; was?: Params }> = [];
	actions.forEach((action, i) => {
		const place = `actions.${i}`;
		const part = circuit.parts.find(({ name }) => name === action.part);
		if (!part) {
			const names = circuit.parts.map(({ name }) => name);
			faults.push({ code: 'unknown_part', at: `${place}.part`, message: `There is no part ${action.part}.`, ...choices(action.part, names) });
		}
		const at = readQuantity(action.at, 's', `${place}.at`, faults);
		if (at !== null && !(at >= 0 && at < stop)) {
			faults.push({ code: 'out_of_range', at: `${place}.at`, message: `It has to be from 0 to before the end, ${formatWithUnit(stop, 's')}.` });
		}
		const held = action.for === undefined ? null : readQuantity(action.for, 's', `${place}.for`, faults);
		if (held !== null && !(held > 0)) faults.push({ code: 'out_of_range', at: `${place}.for`, message: 'It has to be above zero.' });
		if ((action.to === undefined) === (action.set === undefined)) {
			faults.push({ code: 'one_of', at: place, message: 'Give to or set, and not both.' });
			return;
		}
		if (!part || at === null) return;
		// The engine takes a change after its start, and not at it.
		const move = { at: Math.max(at, stop * AT_ONCE), part, place };
		if (action.to !== undefined) {
			const on = positionOf(circuit, part, action.to, place, faults);
			if (on === null) return;
			// Not a change, but a way to say how things are at the start.
			if (at === 0 && held === null && on === startsOn(part)) return;
			thrown.push({ ...move, on, back: false });
			if (held !== null) thrown.push({ ...move, at: move.at + held, on: !on, back: true });
		} else {
			const params = readValues(part, action.set!, `${place}.set`, faults);
			if (params === null) return;
			const was = {};
			turned.push({ ...move, params, was });
			// Filled in when the first of the two is done: what it goes back to may be another action's doing.
			if (held !== null) turned.push({ ...move, at: move.at + held, params: was });
		}
	});
	if (faults.length > 0) return [];
	const inOrder = <T extends Move>(moves: T[]) => moves.sort((a, b) => a.at - b.at);
	return [...planThrows(inOrder(thrown), faults), ...planTurns(circuit, inOrder(turned), faults)];
}

/** Whether a word means the part moved or at rest, or null when it is not a word for that part. */
function positionOf(circuit: Circuit, part: Instance, to: string, place: string, faults: Fault[]): boolean | null {
	if (!OPERABLE.has(part.kind)) {
		const valid = circuit.parts.filter(({ kind }) => OPERABLE.has(kind)).map(({ name }) => name);
		faults.push({
			code: 'not_operable',
			at: `${place}.to`,
			message: `${part.name} is not a button, a switch or a logic toggle. To change a value of it, use set.`,
			...(valid.length > 0 ? { valid } : {})
		});
		return null;
	}
	const words = POSITIONS[part.kind];
	if (!words.includes(to)) {
		faults.push({ code: 'invalid_value', at: `${place}.to`, message: `${part.name} cannot be ${to}.`, valid: [...words] });
		return null;
	}
	if (isScheduled(part)) {
		faults.push({
			code: 'scheduled',
			at: `${place}.part`,
			message: `${part.name} moves by itself: its param action is ${part.params.action}. Set action to manual first.`
		});
		return null;
	}
	return to === words[0];
}

function readValues(part: Instance, given: Record<string, string | number>, place: string, faults: Fault[]): Params | null {
	if (OPERABLE.has(part.kind)) {
		faults.push({ code: 'not_live', at: place, message: `Use to for ${part.name}.`, valid: [...POSITIONS[part.kind]] });
		return null;
	}
	const known = faults.length;
	const params = Object.fromEntries(
		Object.entries(given).flatMap(([key, value]) => {
			const read = readParam(part.kind, key, value, `${place}.${key}`, faults);
			return read === null ? [] : [[key, read] as const];
		})
	);
	return faults.length > known ? null : params;
}

/** Whether a part starts in the position its first word is for. */
const startsOn = (part: Instance): boolean =>
	part.kind === 'toggle' ? part.params.state === 'high' : part.kind !== 'pushbutton' && restingContact(part) === 1;

function planThrows(moves: ReadonlyArray<Move & { on: boolean; back: boolean }>, faults: Fault[]): Work[] {
	const times = new Map<Instance, number[]>();
	for (const { at, part, on, back, place } of moves) {
		const own = times.get(part) ?? [];
		times.set(part, own);
		// Each time is one change of position, so how many there have been says where it is.
		const isOn = startsOn(part) !== (own.length % 2 === 1);
		if (isOn !== on) own.push(at);
		else if (!back) {
			const word = POSITIONS[part.kind][on ? 0 : 1];
			faults.push({ code: 'no_change', at: `${place}.to`, message: `${part.name} is ${word} already at ${formatWithUnit(at, 's')}.` });
		}
	}
	return [...times].map(([part, own]): Work => {
		if (CONTACTS.has(part.kind)) {
			// The whole of its movement at once, with the bounce the app gives it.
			return (run) => run.setWaveform(`${part.name}__actuator`, { type: 'pwl', points: contactControl(part, own) });
		}
		return (run) => own.every((at, i) => run.setLogic(part.name, startsOn(part) === (i % 2 === 1) ? 'high' : 'low', at));
	});
}

/** Each new value as the change it makes to what the engine was given, which is how the app turns a knob. */
function planTurns(circuit: Circuit, moves: ReadonlyArray<Move & { params: Params; was?: Params }>, faults: Fault[]): Work[] {
	const works: Work[] = [];
	let now = circuit;
	for (const { at, part, params, was, place } of moves) {
		const before = now.parts.find(({ name }) => name === part.name)!.params;
		if (was) for (const key of Object.keys(params)) was[key] = before[key];
		const next = readCircuit(withParams(now, part.name, params));
		const changes = liveChanges(now.compiled.netlist, next.compiled.netlist);
		if (changes === null) {
			faults.push({
				code: 'not_live',
				at: `${place}.set`,
				message: `${Object.keys(params).join(', ')} of ${part.name} cannot change during a run. A resistance, a position or the level of a source can. For this, edit the circuit and simulate again.`
			});
			break;
		}
		for (const { element, change } of changes) works.push((run) => run.retune(element, change, at));
		now = next;
	}
	return works;
}
