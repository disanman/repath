/**
 * What stands on the modules beside the board, in each one's own frame: `x`
 * and `z` from its centre, heights above the top of its circuit board. A
 * run does not show on them yet: a servo's horn is where every servo starts
 * and the displays are dark.
 */

import { LCD_BEZEL, LCD_GLASS, LCD_KIND } from '../../../schematic/lcd';
import { MATRIX_FACE, MATRIX_KIND } from '../../../schematic/max7219';
import { MOTOR_KIND } from '../../../schematic/motor';
import { SERVO_BODY, SERVO_BOSS, SERVO_KIND, SERVO_SHAFT } from '../../../schematic/servo';
import { ULTRASONIC_KIND } from '../../../schematic/ultrasonic';
import { BOARD_COLOURS } from '../../colours';
import { moduleOf, onFace } from '../../modules';
import { slab, type Piece, type PieceMaterial } from '../pieces';
import { MM, PCB_TOP } from '../space';
import type { Standing } from './uno';

type Rectangle = { x: number; y: number; w: number; h: number };

/** A block over a rectangle of the module's symbol, or over one of the module. */
function block(name: string, r: Rectangle, from: number, to: number, colour: string, material: PieceMaterial = 'plastic'): Standing {
	return {
		name,
		box: [r.x, r.y, r.x + r.w, r.y + r.h],
		from,
		to,
		pieces: [{ ...slab(r.x, r.y, r.w, r.h, from, to, colour, 0.3 * MM), material }]
	};
}

const lcdFace = moduleOf(LCD_KIND)!.face!;
const matrixFace = moduleOf(MATRIX_KIND)!.face!;
const servoFace = moduleOf(SERVO_KIND)!.face!;

const servoCase = onFace(servoFace, SERVO_BODY);
const shaft = { x: servoFace.x + SERVO_SHAFT.x * servoFace.scale, y: servoFace.y };
const SERVO_BLUE = '#2f5fa8';
/** The case stands on the table, not on a circuit board. */
const TABLE = -PCB_TOP;

function servo(): Standing[] {
	const boss = SERVO_BOSS * servoFace.scale;
	const top = 22.5 * MM;
	const round: Piece = {
		shape: 'cylinder',
		geometry: { radius: boss, height: 4 * MM, sides: 24 },
		at: { position: [shaft.x, TABLE + top + 2 * MM, shaft.y] },
		material: 'plastic',
		colour: SERVO_BLUE
	};
	const ears = { x: servoCase.x - 36, y: servoCase.y + 6, w: servoCase.w + 72, h: servoCase.h - 12 };
	const horn = { x: shaft.x - 9, y: shaft.y - 63, w: 18, h: 76 };
	return [
		block('case', servoCase, TABLE, TABLE + top, SERVO_BLUE),
		block('ears', ears, TABLE + 16 * MM, TABLE + 18.5 * MM, SERVO_BLUE),
		{ name: 'boss', box: [shaft.x - boss, shaft.y - boss, shaft.x + boss, shaft.y + boss], from: TABLE + top, to: TABLE + top + 4 * MM, pieces: [round] },
		block('horn', horn, TABLE + top + 4 * MM, TABLE + top + 6 * MM, '#e8eaee')
	];
}

/** One of an HC-SR04's transducers: a steel can 16 mm across and 12 mm high, a dark mesh in its mouth. */
function can(name: string, x: number): Standing {
	const [y, radius, height] = [-12, 63, 12 * MM];
	const round = (r: number, from: number, to: number, colour: string, material: PieceMaterial): Piece => ({
		shape: 'cylinder',
		geometry: { radius: r, height: to - from, sides: 32 },
		at: { position: [x, (from + to) / 2, y] },
		material,
		colour
	});
	return {
		name,
		box: [x - radius, y - radius, x + radius, y + radius],
		from: 0,
		to: height,
		pieces: [round(radius, 0, height, BOARD_COLOURS.shell, 'metal'), round(radius - 10, height, height + 0.1 * MM, BOARD_COLOURS.chip, 'plastic')]
	};
}

/** What stands on each kind of module. */
export const MODULE_STANDING: Readonly<Record<string, readonly Standing[]>> = {
	[LCD_KIND]: [
		block('bezel', onFace(lcdFace, LCD_BEZEL), 0, 7 * MM, BOARD_COLOURS.chip),
		block('glass', onFace(lcdFace, LCD_GLASS), 7 * MM, 7.2 * MM, '#22408f', 'gloss')
	],
	[MATRIX_KIND]: [
		block('matrix', onFace(matrixFace, MATRIX_FACE), 0, 12 * MM, BOARD_COLOURS.chip, 'gloss'),
		block('driver', { x: -116, y: 104, w: 232, h: 44 }, 0, 4 * MM, BOARD_COLOURS.chip)
	],
	[SERVO_KIND]: servo(),
	[ULTRASONIC_KIND]: [can('T', -102), can('R', 102)],
	// The can lies on the table, 15 mm high, with the shaft out of the middle of its end.
	[MOTOR_KIND]: [
		block('case', { x: -108, y: -79, w: 200, h: 130 }, TABLE, TABLE + 15 * MM, BOARD_COLOURS.shell, 'metal'),
		block('shaft', { x: -171, y: -22, w: 63, h: 16 }, TABLE + 6.5 * MM, TABLE + 8.5 * MM, BOARD_COLOURS.shell, 'metal')
	],
	relay: [block('case', { x: -75, y: -61, w: 150, h: 92 }, 0, 15.5 * MM, '#2459a8')]
};
