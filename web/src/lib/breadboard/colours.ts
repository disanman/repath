/**
 * The physical colours of the board and the parts, and the size of a drawn
 * hole: what both drawings of a breadboard share, the flat one and the 3D one.
 *
 * Whatever the theme: a white board, red and blue rail lines, a jumper in the
 * colour it was given.
 */

import { PITCH } from './board';
import { ledColour } from '../schematic/led';
import type { JumperColour } from './lower';

/** The physical colours: what the board and the parts look like on a desk. */
export const BOARD_COLOURS = {
	plastic: '#e4e6ea',
	edge: '#b4bac4',
	channel: '#cdd1d8',
	hole: '#3b4048',
	print: '#6b717c',
	plus: '#d0393b',
	minus: '#2f62c8',
	leg: '#a3a9b2',
	/** A part's name, printed on the white board. */
	ink: '#2c3038',
	resistor: '#d8c39a',
	capacitor: '#d9902f',
	/** A glass diode, and the band at a diode's cathode: black on glass, silver on black. */
	glass: '#c9713a',
	bandOnGlass: '#17181b',
	bandOnBlack: '#d5d9df',
	battery: '#2d3138',
	button: '#2a2d33',
	cap: '#5a606a',
	trimmer: '#2f5fa8',
	knob: '#dfe3ea',
	/** An Uno's circuit board and the sockets on it; the flat view draws both as lines. */
	pcb: '#1d7a7e',
	header: '#1d1f23',
	/** What is printed on an Uno's circuit board. */
	silk: '#e9f2f1',
	/** The plastic over the end of a jumper's wire. */
	sleeve: '#23262b',
	/** A battery's band, and the shell of an Uno's USB socket. */
	band: '#c9a43a',
	shell: '#c5c9cf',
	/** The black plastic of a chip, a jack, a pin header's base. */
	chip: '#25272c'
} as const;

export const JUMPER_INK: Readonly<Record<JumperColour, string>> = {
	red: '#d63b3b',
	black: '#26282c',
	blue: '#2f6fd6',
	green: '#2f9e4f',
	yellow: '#e2c12c',
	orange: '#e8862a',
	white: '#eeeeee'
};

/**
 * An LED's lens as a solid thing with no current through it: its colour,
 * deep, as tinted plastic is. Darker than the light it gives, so a lit lens
 * is seen to be lit.
 */
export function lensInk(value: unknown): string {
	const part = (channel: number) =>
		Math.round(channel * 0.55)
			.toString(16)
			.padStart(2, '0');
	const [r, g, b] = ledColour(value).rgb;
	return `#${part(r)}${part(g)}${part(b)}`;
}

/** Side of a drawn hole, in world units. */
export const HOLE_SIZE = 0.36 * PITCH;
