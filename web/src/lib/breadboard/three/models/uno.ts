/**
 * What stands on an Uno's circuit board: the USB socket, the barrel jack,
 * the reset button, the chip, the ICSP pins, and the small parts between
 * them that an R3 has.
 *
 * In the board's own frame: `x` and `z` from its centre, as its art has
 * them, and heights above its top. Heights are the real parts'. Footprints
 * are the ones the flat view draws, a little smaller than the real ones, so
 * each thing stands on its own outline in the print.
 */

import type { Vec2 } from '../../../canvas/geometry';
import { BOARD_COLOURS } from '../../colours';
import { INKS } from '../inks';
import { label } from '../labels';
import { slab, turnTo, type Piece, type PieceMaterial } from '../pieces';
import { MM } from '../space';

/**
 * A thing on a circuit board: its footprint from the board's centre, left,
 * top, right and bottom, the heights it is between, and what it is made of.
 */
export interface Standing {
	name: string;
	box: readonly [number, number, number, number];
	from: number;
	to: number;
	pieces: Piece[];
}

/** A block over a footprint, in one material. */
function block(box: Standing['box'], from: number, to: number, colour: string, material: PieceMaterial, bevel?: number): Piece {
	const [left, top, right, bottom] = box;
	return { ...slab(left, top, right - left, bottom - top, from, to, colour, bevel), material };
}

const standing = (name: string, box: Standing['box'], from: number, to: number, pieces: Piece[]): Standing => ({ name, box, from, to, pieces });

/** The turn of a shape that is raised to the left, out of the board's edge: its outline's `x` is then height, and its `y` still the depth. */
const LEFTWARD = turnTo([-1, 0, 0]);

/** A rectangle standing across the board, its upper corners cut: heights along `x`. */
const portal = (from: number, to: number, half: number, cut: number): Vec2[] => [
	{ x: from, y: -half },
	{ x: to - cut, y: -half },
	{ x: to, y: -half + cut },
	{ x: to, y: half - cut },
	{ x: to - cut, y: half },
	{ x: from, y: half }
];

/** A USB-B socket: a folded steel shell open to the left, with the white tongue the plug goes over. */
function usb(): Standing {
	const box = [-272, -160, -200, -100] as const;
	const height = 10.9 * MM;
	const [half, wall, middle] = [(box[3] - box[1]) / 2, 0.6 * MM, (box[1] + box[3]) / 2];
	const back = -238;
	return standing('usb', box, 0, height, [
		{
			shape: 'extrude',
			geometry: {
				outline: portal(0, height, half, 1 * MM),
				holes: [portal(1 * MM, height - wall, half - wall, 1.6 * MM)],
				depth: box[2] - box[0]
			},
			at: { position: [box[2], 0, middle], quaternion: LEFTWARD },
			material: 'metal',
			colour: INKS.tin
		},
		block([back, box[1] + wall, box[2] - wall, box[3] - wall], wall, height - wall, INKS.black, 'plastic'),
		block([box[0] + 6, middle - 2.4 * MM, back, middle + 2.4 * MM], 4 * MM, 7.2 * MM, INKS.insert, 'plastic', 0.3 * MM)
	]);
}

/** A barrel jack: a square face with a round mouth, a pin in the middle of it, and a barrel behind. */
function jack(): Standing {
	const box = [-276, 90, -196, 150] as const;
	const height = 11 * MM;
	const face = -248;
	const [half, middle, axis] = [(box[3] - box[1]) / 2, (box[1] + box[3]) / 2, 6.4 * MM];
	const mouth = Array.from({ length: 20 }, (_, i): Vec2 => {
		const angle = (i / 20) * 2 * Math.PI;
		return { x: axis + 3.05 * MM * Math.cos(angle), y: 3.05 * MM * Math.sin(angle) };
	});
	return standing('jack', box, 0, height, [
		{
			shape: 'extrude',
			geometry: { outline: portal(0, height, half, 0.8 * MM), holes: [mouth], depth: face - box[0] },
			at: { position: [face, 0, middle], quaternion: LEFTWARD },
			material: 'plastic',
			colour: BOARD_COLOURS.chip
		},
		{
			shape: 'cylinder',
			geometry: { radius: 3.55 * MM, height: box[2] - face, sides: 22 },
			at: { position: [(face + box[2]) / 2, axis, middle], quaternion: LEFTWARD },
			material: 'plastic',
			colour: BOARD_COLOURS.chip
		},
		block([face, middle - 3.3 * MM, box[2], middle + 3.3 * MM], 0, 5.4 * MM, BOARD_COLOURS.chip, 'plastic', 0.3 * MM),
		{
			shape: 'cylinder',
			geometry: { radius: 0.95 * MM, height: face - box[0] - 5, sides: 10 },
			at: { position: [(face + box[0] + 5) / 2, axis, middle], quaternion: LEFTWARD },
			material: 'metal',
			colour: INKS.tin
		}
	]);
}

function reset(): Standing[] {
	const box = [-196, -86, -172, -62] as const;
	const cap = [-191, -81, -177, -67] as const;
	return [
		standing('reset', box, 0, 2 * MM, [
			block(box, 0, 1.7 * MM, BOARD_COLOURS.button, 'plastic', 0.2 * MM),
			block([box[0] + 1, box[1] + 1, box[2] - 1, box[3] - 1], 1.6 * MM, 2 * MM, INKS.steel, 'metal', 0.12 * MM)
		]),
		standing('reset-cap', cap, 2 * MM, 3.2 * MM, [
			{
				shape: 'lathe',
				geometry: {
					profile: [
						{ x: 7, y: 0 },
						{ x: 7, y: 0.9 * MM },
						{ x: 5, y: 1.2 * MM },
						{ x: 0, y: 1.2 * MM }
					],
					sides: 16
				},
				at: { position: [(cap[0] + cap[2]) / 2, 2 * MM, (cap[1] + cap[3]) / 2] },
				material: 'plastic',
				colour: BOARD_COLOURS.plus
			}
		])
	];
}

const CHIP = { left: -30, right: 190, top: 60, bottom: 112, legs: 14, first: -20, step: 16 };

/** The ATmega328P in its 28-pin package, its number on it, its notch to the left as the art has it. */
function chip(): Standing[] {
	const { left, right, top, bottom, legs, first, step } = CHIP;
	const height = 4 * MM;
	const box = [left, top, right, bottom] as const;
	const leg = (name: string, x: number, from: number, to: number): Standing => {
		const foot = [x - 2, from, x + 2, to] as const;
		return standing(name, foot, 0, 2.4 * MM, [block(foot, 0, 2.4 * MM, INKS.tin, 'metal')]);
	};
	return [
		standing('chip', box, 0.6 * MM, height, [
			block(box, 0.6 * MM, height, BOARD_COLOURS.chip, 'plastic', 0.4 * MM),
			{
				shape: 'quad',
				geometry: { width: right - left - 8, depth: (right - left - 8) / 8, texture: label('chip') },
				at: { position: [(left + right) / 2, height + 0.04 * MM, (top + bottom) / 2] },
				material: 'print',
				colour: BOARD_COLOURS.chip
			}
		]),
		...Array.from({ length: legs }, (_, i) => first + i * step).flatMap((x, i) => [
			leg(`leg-${i + 1}`, x, top - 6, top),
			leg(`leg-${2 * legs - i}`, x, bottom, bottom + 6)
		])
	];
}

function icsp(): Standing[] {
	const box = [212, -20, 240, 20] as const;
	return [
		standing('icsp', box, 0, 2.5 * MM, [block(box, 0, 2.5 * MM, BOARD_COLOURS.chip, 'plastic', 0.35 * MM)]),
		...[220, 232].flatMap((x) =>
			[-12, 0, 12].map((z) => {
				const pin = [x - 2.5, z - 2.5, x + 2.5, z + 2.5] as const;
				return standing('icsp-pin', pin, 2.5 * MM, 8.5 * MM, [block(pin, 2.5 * MM, 8.5 * MM, INKS.gold, 'metal', 0.18 * MM)]);
			})
		)
	];
}

/** An electrolytic can: a square black foot and an aluminium barrel with a rolled edge. */
function can(name: string, x: number, z: number): Standing {
	const radius = 23;
	const height = 5.4 * MM;
	return standing(name, [x - 25, z - 25, x + 25, z + 25], 0, height, [
		block([x - 25, z - 25, x + 25, z + 25], 0, 0.8 * MM, BOARD_COLOURS.chip, 'plastic', 0.2 * MM),
		{
			shape: 'lathe',
			geometry: {
				profile: [
					{ x: radius, y: 0.8 * MM },
					{ x: radius, y: 1.3 * MM },
					{ x: radius * 0.94, y: 1.6 * MM },
					{ x: radius, y: 1.9 * MM },
					{ x: radius, y: height - 0.4 * MM },
					{ x: radius - 0.4 * MM, y: height },
					{ x: 0, y: height }
				],
				sides: 22
			},
			at: { position: [x, 0, z] },
			material: 'metal',
			colour: INKS.tin
		}
	]);
}

/** A resistor or a small capacitor soldered flat: a body between two tinned ends. */
function chipPart(name: string, x: number, z: number, colour: string, turned = false): Standing {
	const [long, wide, height] = [8, 5, 0.8 * MM];
	const [a, b] = turned ? [wide, long] : [long, wide];
	const core = turned ? ([x - a + 0.4, z - b * 0.55, x + a - 0.4, z + b * 0.55] as const) : ([x - a * 0.55, z - b + 0.4, x + a * 0.55, z + b - 0.4] as const);
	return standing(name, [x - a, z - b, x + a, z + b], 0, height + 0.06 * MM, [
		block([x - a, z - b, x + a, z + b], 0, height, INKS.tin, 'metal'),
		block(core, 0.02 * MM, height + 0.06 * MM, colour, 'plastic')
	]);
}

/** A package with a metal tab on one side and three legs on the other: a voltage regulator. */
function regulator(): Standing {
	const [x, z, height] = [-104, 92, 1.7 * MM];
	const box = [x - 28, z - 26, x + 28, z + 26] as const;
	return standing('regulator', box, 0, height, [
		block([x - 25, z - 14, x + 25, z + 14], 0.1 * MM, height, BOARD_COLOURS.chip, 'plastic', 0.3 * MM),
		block([x - 12, z - 26, x + 12, z - 12], 0, 0.5 * MM, INKS.tin, 'metal'),
		...[-18, 0, 18].map((dx) => block([x + dx - 3, z + 12, x + dx + 3, z + 26], 0, 0.5 * MM, INKS.tin, 'metal'))
	]);
}

/** The second chip, the one that speaks USB: a flat square on a rim of pads. */
function usbChip(): Standing {
	const [x, z, half, height] = [-128, -66, 20, 0.95 * MM];
	const box = [x - half, z - half, x + half, z + half] as const;
	return standing('usb-chip', box, 0, height, [
		block(box, 0, 0.2 * MM, INKS.tin, 'metal'),
		block([x - half + 1.5, z - half + 1.5, x + half - 1.5, z + half - 1.5], 0.05 * MM, height, BOARD_COLOURS.chip, 'plastic', 0.18 * MM)
	]);
}

/** A crystal in its can, round at both ends. */
function crystal(): Standing {
	const [x, z, long, radius, height] = [-62, -66, 30, 14, 3.4 * MM];
	const outline = [1, -1].flatMap((side) =>
		Array.from({ length: 7 }, (_, i): Vec2 => {
			const angle = ((i / 6) * Math.PI - Math.PI / 2) * 1 + (side < 0 ? Math.PI : 0);
			return { x: side * (long - radius) + radius * Math.cos(angle), y: radius * Math.sin(angle) };
		})
	);
	return standing('crystal', [x - long, z - radius, x + long, z + radius], 0, height, [
		{ shape: 'extrude', geometry: { outline, depth: height }, at: { position: [x, 0, z] }, material: 'metal', colour: INKS.tin }
	]);
}

/** Two capacitors by the jack, a crystal by the USB chip, and a few of the small parts round the chips. */
const smallParts = (): Standing[] => [
	can('can-1', -160, 48),
	can('can-2', -160, 104),
	regulator(),
	usbChip(),
	crystal(),
	chipPart('small-1', -128, -32, INKS.ceramic),
	chipPart('small-2', -96, -32, INKS.black),
	chipPart('small-3', -62, -36, INKS.ceramic),
	chipPart('small-4', 6, 38, INKS.ceramic),
	chipPart('small-5', 60, 38, INKS.black),
	chipPart('small-6', 150, -62, INKS.black),
	chipPart('small-7', 176, -62, INKS.black)
];

export const UNO_STANDING: readonly Standing[] = [usb(), jack(), ...reset(), ...chip(), ...icsp(), ...smallParts()];
