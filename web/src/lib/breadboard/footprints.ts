/**
 * How a catalog part sits in a breadboard: its physical legs, the pin each
 * one is, and how far apart they may be.
 *
 * A part with no footprint is not offered on the board. Ideal sources, gate
 * symbols, blocks and imported subcircuits have no physical shape and stay on
 * the schematic.
 *
 * Two legs that name the same pin are joined inside the part, as a board's
 * three GND pins are. That is the push button: four legs in two pairs, so
 * turning it a quarter turn on the board is the mistake it is on the bench.
 */

import { definitionFor, type Instance } from '../schematic/model';
import { holderShape } from './modules';

/** One place on the hole lattice, in pitches from a part's first leg; `row` grows down the board. */
export interface LatticeStep {
	col: number;
	row: number;
}

export interface Footprint {
	/** Each physical leg, in order, and the catalog pin it is. */
	legs: ReadonlyArray<{ name: string; pin: string }>;
	/**
	 * Rigid: the legs keep fixed offsets, one per leg. Flexible: each leg goes
	 * where it is put, its ends between the spans apart, in pitches.
	 */
	shape:
		| { kind: 'rigid'; at: readonly LatticeStep[] }
		| { kind: 'flexible'; minSpan: number; maxSpan: number };
}

/** A two-legged part whose legs are its two pins, under the same names. */
const pair = (a: string, b: string, minSpan: number, maxSpan: number): Footprint => ({
	legs: [
		{ name: a, pin: a },
		{ name: b, pin: b }
	],
	shape: { kind: 'flexible', minSpan, maxSpan }
});

/** A TO-92 with its legs spread to the holes: 1, 2 and 3 from the left, seen from its flat side. */
const to92 = (...pins: [string, string, string]): Footprint => ({
	legs: pins.map((pin) => ({ name: pin, pin })),
	shape: { kind: 'rigid', at: [0, 1, 2].map((col) => ({ col, row: 0 })) }
});

/** The first set, chosen for a first Arduino lesson. */
export const FOOTPRINTS: Readonly<Record<string, Footprint>> = {
	// 0.3 in to 1 in: lying flat over three columns, up to bent out wide.
	resistor: pair('a', 'b', 3, 10),
	// The cathode is the end with the band.
	diode: pair('anode', 'cathode', 3, 10),
	// The anode is the long leg, the cathode the short one by the flat side.
	led: pair('anode', 'cathode', 1, 5),
	// A ceramic disc.
	capacitor: pair('a', 'b', 1, 3),
	// Two flying leads, red and black, each end plugged in anywhere.
	battery: pair('plus', 'minus', 1, Infinity),
	// 0.3 in by 0.2 in, made to straddle the channel: legs 1 and 2 are one
	// side of the switch across the channel, 3 and 4 the other side.
	pushbutton: {
		legs: [
			{ name: '1', pin: 'a' },
			{ name: '2', pin: 'a' },
			{ name: '3', pin: 'b' },
			{ name: '4', pin: 'b' }
		],
		shape: {
			kind: 'rigid',
			at: [
				{ col: 0, row: 0 },
				{ col: 0, row: 3 },
				{ col: 2, row: 0 },
				{ col: 2, row: 3 }
			]
		}
	},
	temperature: to92('VCC', 'OUT', 'GND'),
	// As a 2N3904, a 2N3906 and a 2N7000 have them. Other parts in the same case differ.
	npn: to92('emitter', 'base', 'collector'),
	pnp: to92('emitter', 'base', 'collector'),
	nmos: to92('source', 'gate', 'drain'),
	// Three legs in a row, 0.2 in apart.
	potentiometer: {
		legs: [
			{ name: 'a', pin: 'a' },
			{ name: 'wiper', pin: 'wiper' },
			{ name: 'b', pin: 'b' }
		],
		shape: {
			kind: 'rigid',
			at: [
				{ col: 0, row: 0 },
				{ col: 2, row: 0 },
				{ col: 4, row: 0 }
			]
		}
	}
};

/** How a part of this kind sits in holes, or undefined if it cannot go on a board. */
export function footprintOf(kind: string): Footprint | undefined {
	return Object.hasOwn(FOOTPRINTS, kind) ? FOOTPRINTS[kind] : undefined;
}

/**
 * The sockets of a part that holds them, an Uno or a module: one per header pin,
 * by the catalog's pin name (`D13`, `GND`, `GND2`), never by its print. Three
 * sockets are printed `GND`, and by print two jumpers in two of them would be
 * in one socket. Empty for a part that is not a board.
 */
export function socketsOf(instance: Instance): string[] {
	if (!holderShape(instance.kind)) return [];
	return definitionFor(instance).pins.map((pin) => pin.name);
}

/** What a socket has printed by it: `13` for `D13`, `GND` for `GND2`. */
export function socketPrint(instance: Instance, socket: string): string {
	return holderShape(instance.kind)?.silkscreen[socket] ?? socket;
}
