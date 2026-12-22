/**
 * The modules that lie beside a breadboard and join it by jumpers: a servo,
 * an LCD, a motor, a relay.
 *
 * Each has the shape a circuit board has (`BoardShape`), so both views draw
 * it and plug jumpers into it as they do an Uno. Sizes are the real ones, in
 * table units, where a pitch is 2.54 mm; the schematic's symbols are smaller,
 * and are put on the module at `face`. The sockets are on the edge nearest
 * the board, a pitch apart, whatever edge the real header is on.
 *
 * No import of the drawing: the compiler's code reads this too.
 */

import type { BoardShape } from '../schematic/chips';
import { chipOf } from '../schematic/model';
import { LCD_BEZEL, LCD_GLASS, LCD_KIND, LCD_LEGS } from '../schematic/lcd';
import { MATRIX_FACE, MATRIX_KIND, MATRIX_LEGS } from '../schematic/max7219';
import { MOTOR_KIND } from '../schematic/motor';
import { SERVO_BODY, SERVO_BOSS, SERVO_KIND, SERVO_LEGS, SERVO_SHAFT } from '../schematic/servo';
import { ULTRASONIC_KIND, ULTRASONIC_LEGS } from '../schematic/ultrasonic';
import { PITCH } from './board';

export interface Module extends BoardShape {
	/** Where the symbol's origin is on the module, and how much larger the module is: what a run shows is drawn there. */
	face?: { x: number; y: number; scale: number };
	/** The colour of its circuit board, or of its plug, in 3D. */
	colour: string;
}

/** Sockets in a row along the bottom, a pitch apart, about the middle and level with the board's columns. */
const row = (names: readonly string[], y: number) =>
	Object.fromEntries(names.map((name, i) => [name, { x: (i - Math.floor(names.length / 2)) * PITCH, y }]));

const box = (x: number, y: number, w: number, h: number) => `M${x} ${y} H${x + w} V${y + h} H${x} Z`;
const circle = (x: number, y: number, r: number) => `M${x - r} ${y} A${r} ${r} 0 0 0 ${x + r} ${y} A${r} ${r} 0 0 0 ${x - r} ${y}`;

type Rectangle = { x: number; y: number; w: number; h: number };

/** A rectangle of the symbol, where it is on the module. */
export function onFace(face: NonNullable<Module['face']>, r: Rectangle): Rectangle {
	return { x: face.x + r.x * face.scale, y: face.y + r.y * face.scale, w: r.w * face.scale, h: r.h * face.scale };
}
const boxOf = (r: Rectangle) => box(r.x, r.y, r.w, r.h);

/** A 16×2 module, 80 mm by 36 mm, with the glass a little above the middle. */
const LCD_FACE = { x: -13, y: -10, scale: 3.3 };
const LCD: Module = {
	pins: row(LCD_LEGS, 120),
	lead: 0,
	silkscreen: Object.fromEntries(LCD_LEGS.map((leg) => [leg, leg])),
	body: { x: -310, y: -140, w: 620, h: 280 },
	lights: [],
	face: LCD_FACE,
	colour: '#1f7a4a',
	art: {
		strokes: [
			box(-310, -140, 620, 280),
			boxOf(onFace(LCD_FACE, LCD_BEZEL)),
			boxOf(onFace(LCD_FACE, LCD_GLASS)),
			...[-1, 1].flatMap((side) => [circle(side * 294, -124, 11), circle(side * 294, 124, 11)])
		],
		fills: [],
		print: []
	}
};

/** The MAX7219 module, 32 mm by 50 mm: the matrix over the chip, the way in at the bottom and the way out at the top. */
const MATRIX_FACE_AT = { x: 0, y: -30, scale: 2.9 };
const MATRIX: Module = {
	pins: { ...row(MATRIX_LEGS, 180), DOUT: { x: 0, y: -180 } },
	lead: 0,
	silkscreen: Object.fromEntries([...MATRIX_LEGS, 'DOUT'].map((leg) => [leg, leg])),
	body: { x: -130, y: -200, w: 260, h: 400 },
	lights: [],
	face: MATRIX_FACE_AT,
	colour: '#2b3a67',
	art: {
		strokes: [box(-130, -200, 260, 400), boxOf(onFace(MATRIX_FACE_AT, MATRIX_FACE)), box(-116, 104, 232, 44)],
		fills: [],
		print: [{ x: 0, y: 126, text: 'MAX7219', size: 11 }]
	}
};

/** An SG90, 23 mm by 12 mm with an ear at each end, and its cable down to a plug. */
const SERVO_FACE = { x: -15, y: -20, scale: 2.25 };
const SERVO_CASE = onFace(SERVO_FACE, SERVO_BODY);
const EAR = 36;
const PLUG = { x: -1.6 * PITCH, y: 92, w: 3.2 * PITCH, h: 44 };
const SERVO: Module = {
	pins: row(SERVO_LEGS, 120),
	lead: 0,
	silkscreen: Object.fromEntries(SERVO_LEGS.map((leg) => [leg, leg])),
	body: {
		x: SERVO_CASE.x - EAR,
		y: SERVO_CASE.y - 40,
		w: SERVO_CASE.w + 2 * EAR,
		h: PLUG.y + PLUG.h - (SERVO_CASE.y - 40)
	},
	lights: [],
	face: SERVO_FACE,
	colour: '#26282c',
	art: {
		// The plug first: it is what the sockets are in.
		strokes: [
			boxOf(PLUG),
			boxOf(SERVO_CASE),
			boxOf({ x: SERVO_CASE.x - EAR, y: SERVO_CASE.y + 6, w: EAR, h: SERVO_CASE.h - 12 }),
			boxOf({ x: SERVO_CASE.x + SERVO_CASE.w, y: SERVO_CASE.y + 6, w: EAR, h: SERVO_CASE.h - 12 }),
			circle(SERVO_FACE.x + SERVO_SHAFT.x * SERVO_FACE.scale, SERVO_FACE.y, SERVO_BOSS * SERVO_FACE.scale),
			...SERVO_LEGS.map((_, i) => {
				const x = (i - 1) * PITCH;
				return `M${x} ${PLUG.y} C${x} 60 ${x / 2 - 60} 70 ${x / 2 - 60} ${SERVO_CASE.y + SERVO_CASE.h}`;
			})
		],
		fills: [],
		print: []
	}
};

/** An HC-SR04, 45 mm by 20 mm, face up. Nothing on it changes in a run. */
const CAN = { x: 102, y: -12, r: 63 };
const ULTRASONIC: Module = {
	pins: row(ULTRASONIC_LEGS, 66),
	lead: 0,
	silkscreen: Object.fromEntries(ULTRASONIC_LEGS.map((leg) => [leg, leg])),
	body: { x: -177, y: -79, w: 354, h: 158 },
	lights: [],
	colour: '#1f4f9a',
	art: {
		strokes: [
			box(-177, -79, 354, 158),
			...[-1, 1].flatMap((side) => [circle(side * CAN.x, CAN.y, CAN.r), circle(side * CAN.x, CAN.y, CAN.r - 14)])
		],
		fills: [],
		print: [
			{ x: -CAN.x, y: CAN.y, text: 'T', size: 14 },
			{ x: CAN.x, y: CAN.y, text: 'R', size: 14 },
			{ x: 0, y: -62, text: 'HC-SR04', size: 10 }
		]
	}
};

/** A 130 motor, 27.5 mm by 20 mm lying down, its 2 mm shaft out to the left and its two leads in a plug. */
const MOTOR_CASE = { x: -108, y: -79, w: 216, h: 158 };
const MOTOR: Module = {
	pins: row(['plus', 'minus'], 66),
	lead: 0,
	silkscreen: { plus: '+', minus: '−' },
	body: { ...MOTOR_CASE, x: MOTOR_CASE.x - 63, w: MOTOR_CASE.w + 63 },
	lights: [],
	// Its speed is written on its case.
	face: { x: 0, y: -20, scale: 1.6 },
	colour: '#8d949e',
	art: {
		strokes: [boxOf(MOTOR_CASE), box(MOTOR_CASE.x - 63, -8, 63, 16)],
		fills: [],
		print: []
	}
};

/**
 * A bare relay, 19 mm by 15.5 mm, with its five pins in a row: the real ones
 * are on no lattice a breadboard has, so it is wired up from beside it. The
 * coil's two are A1 and A2, as IEC 60947 names them.
 */
const RELAY: Module = {
	// The coil over the rails and a transistor, the contact that closes over what it feeds.
	pins: row(['no', 'nc', 'com', 'a', 'b'], 48),
	lead: 0,
	silkscreen: { a: 'A1', b: 'A2', com: 'COM', no: 'NO', nc: 'NC' },
	body: { x: -75, y: -61, w: 150, h: 122 },
	lights: [],
	colour: '#2459a8',
	art: { strokes: [box(-75, -61, 150, 122)], fills: [], print: [{ x: 0, y: -22, text: 'RELAY', size: 11 }] }
};

const MODULES: Readonly<Record<string, Module>> = {
	[MOTOR_KIND]: MOTOR,
	relay: RELAY,
	[ULTRASONIC_KIND]: ULTRASONIC,
	[LCD_KIND]: LCD,
	[MATRIX_KIND]: MATRIX,
	[SERVO_KIND]: SERVO
};

/** The kinds of module that go beside a breadboard. */
export const MODULE_KINDS: readonly string[] = Object.keys(MODULES);

/** How a module of this kind is, beside a breadboard, or undefined for a part that is not one. */
export function moduleOf(kind: string): Module | undefined {
	return Object.hasOwn(MODULES, kind) ? MODULES[kind] : undefined;
}

/** The shape of a part that lies beside the board and holds sockets: an Uno's, or a module's. */
export function holderShape(kind: string): BoardShape | undefined {
	return chipOf(kind)?.board ?? moduleOf(kind);
}
