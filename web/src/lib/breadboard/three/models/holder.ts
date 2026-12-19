/**
 * A part that holds sockets, as an Uno does, as pieces: its circuit board
 * raised from the outline the flat view draws, with that drawing printed on
 * it, a header over each run of sockets, and what stands on the board: the
 * USB socket, the barrel jack, the reset button, the chip, the ICSP pins and
 * the board's own lights.
 */

import type { Rect, Vec2 } from '../../../canvas/geometry';
import { ledInk } from '../../../schematic/led';
import { chipOf, type Instance, type Point } from '../../../schematic/model';
import { PITCH } from '../../board';
import { BOARD_COLOURS, HOLE_SIZE } from '../../colours';
import { socketsOf } from '../../footprints';
import { holeKey } from '../../lower';
import { socketOffset } from '../../table';
import { ROUND_SIDES, SKIN, shadow, slab, type HoleSet, type Piece, type PieceMaterial } from '../pieces';
import { MM, PCB_TOP, SOCKET_TOP } from '../space';
import { SHADOW_MARGIN } from './board';

/** The texture a board's print is painted to, by the kind of board. */
export const holderPrint = (kind: string) => `holder-print/${kind}`;

/**
 * A thing standing on a circuit board: its footprint from the board's
 * centre, left, top, right and bottom as the board's art draws it, and the
 * heights it is between, above the board's top.
 */
export interface Standing {
	name: string;
	box: readonly [number, number, number, number];
	from: number;
	to: number;
	material: PieceMaterial;
	colour: string;
	/** A round one: a cylinder as wide as the box. */
	round?: boolean;
}

const UNO_CHIP = { left: -30, right: 190, top: 60, bottom: 112, legs: 14, first: -20, step: 16 };

/**
 * What stands on an Uno. Each footprint is one the board's art draws, so the
 * solid is over its own outline in the print. Heights are the real parts'.
 */
const UNO_STANDING: readonly Standing[] = [
	{ name: 'usb', box: [-272, -160, -200, -100], from: 0, to: 10.9 * MM, material: 'metal', colour: BOARD_COLOURS.shell },
	{ name: 'jack', box: [-276, 90, -196, 150], from: 0, to: 11 * MM, material: 'plastic', colour: BOARD_COLOURS.chip },
	{ name: 'reset', box: [-196, -86, -172, -62], from: 0, to: 2 * MM, material: 'metal', colour: BOARD_COLOURS.shell },
	{ name: 'reset-cap', box: [-191, -81, -177, -67], from: 2 * MM, to: 3.2 * MM, material: 'plastic', colour: BOARD_COLOURS.plus, round: true },
	{
		name: 'chip',
		box: [UNO_CHIP.left, UNO_CHIP.top, UNO_CHIP.right, UNO_CHIP.bottom],
		from: 0.6 * MM,
		to: 4 * MM,
		material: 'plastic',
		colour: BOARD_COLOURS.chip
	},
	...Array.from({ length: UNO_CHIP.legs }, (_, i) => UNO_CHIP.first + i * UNO_CHIP.step).flatMap((x, i): Standing[] => [
		{ name: `leg-${i + 1}`, box: [x - 2, UNO_CHIP.top - 6, x + 2, UNO_CHIP.top], from: 0, to: 2.4 * MM, material: 'metal', colour: BOARD_COLOURS.leg },
		{
			name: `leg-${2 * UNO_CHIP.legs - i}`,
			box: [x - 2, UNO_CHIP.bottom, x + 2, UNO_CHIP.bottom + 6],
			from: 0,
			to: 2.4 * MM,
			material: 'metal',
			colour: BOARD_COLOURS.leg
		}
	]),
	{ name: 'icsp', box: [212, -20, 240, 20], from: 0, to: 2.5 * MM, material: 'plastic', colour: BOARD_COLOURS.chip },
	...[220, 232].flatMap((x) =>
		[-12, 0, 12].map(
			(y): Standing => ({
				name: `icsp-pin`,
				box: [x - 2.5, y - 2.5, x + 2.5, y + 2.5],
				from: 2.5 * MM,
				to: 8.5 * MM,
				material: 'metal',
				colour: BOARD_COLOURS.leg
			})
		)
	)
];

/** What stands on each kind of board, by the chip's id. */
const STANDING: Readonly<Record<string, readonly Standing[]>> = { ArduinoUno: UNO_STANDING };

/** What stands on a board of this kind, besides its headers. */
export function standingOn(kind: string): readonly Standing[] {
	const id = chipOf(kind)?.id ?? '';
	return Object.hasOwn(STANDING, id) ? STANDING[id] : [];
}

/** One of a board's own lights: 1.6 mm by 0.8 mm, as a surface-mount LED is. */
const LIGHT = { w: 12, d: 7, height: 0.7 * MM };

/**
 * The corners of an outline given as SVG path data, from the few commands
 * the board art uses. A rounded corner is cut straight across: it is a
 * millimetre wide.
 */
export function outlineOf(path: string): Vec2[] {
	const points: Vec2[] = [];
	let at = { x: 0, y: 0 };
	for (const [, command, rest] of path.matchAll(/([MLHVAZ])([^MLHVAZ]*)/g)) {
		const n = rest.trim().split(/[\s,]+/).filter(Boolean).map(Number);
		if (command === 'M' || command === 'L') at = { x: n[0], y: n[1] };
		else if (command === 'H') at = { x: n[0], y: at.y };
		else if (command === 'V') at = { x: at.x, y: n[0] };
		else if (command === 'A') at = { x: n[5], y: n[6] };
		else continue;
		points.push(at);
	}
	// A path that comes back to where it began says that corner once.
	const [first, last] = [points[0], points[points.length - 1]];
	if (points.length > 1 && first.x === last.x && first.y === last.y) points.pop();
	return points;
}

/** Each socket's place from the part's centre, by name. */
function sockets(instance: Instance): Array<{ name: string; at: Point }> {
	return socketsOf(instance).flatMap((name) => {
		const at = socketOffset(instance, name);
		return at ? [{ name, at }] : [];
	});
}

/** The runs of sockets a header stands over: one line each, a pitch apart, with no gap. */
export function headerRuns(instance: Instance): Array<{ x: number; y: number; count: number }> {
	const rows = new Map<number, number[]>();
	for (const { at } of sockets(instance)) rows.set(at.y, [...(rows.get(at.y) ?? []), at.x]);
	const runs: Array<{ x: number; y: number; count: number }> = [];
	for (const [y, xs] of rows) {
		xs.sort((a, b) => a - b);
		let from = 0;
		for (let i = 1; i <= xs.length; i++) {
			if (i < xs.length && xs[i] - xs[i - 1] <= PITCH + 1e-6) continue;
			runs.push({ x: xs[from], y, count: i - from });
			from = i;
		}
	}
	return runs;
}

/** The outline of a kind of board, from its art, about its centre; empty for a part that is not one. */
export function holderOutline(kind: string): Vec2[] {
	const outline = outlineOf(chipOf(kind)?.board?.art.strokes[0] ?? '');
	return outline.length >= 3 ? outline : [];
}

/** The box around an outline. */
export function boundsOf(outline: readonly Vec2[]): Rect {
	const xs = outline.map((p) => p.x);
	const ys = outline.map((p) => p.y);
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function holderPieces(instance: Instance, at: Point): Piece[] {
	const shape = chipOf(instance.kind)?.board;
	if (!shape) return [];
	const outline = holderOutline(instance.kind);
	const pieces: Piece[] = [];
	if (outline.length >= 3) {
		const box = boundsOf(outline);
		pieces.push(shadow(at.x + box.x, at.y + box.y, box.w, box.h, SHADOW_MARGIN));
		pieces.push({
			shape: 'extrude',
			geometry: { outline, depth: PCB_TOP, texture: { name: holderPrint(instance.kind), region: [0, 0, 1, 1] } },
			at: { position: [at.x, 0, at.y] },
			material: 'print',
			colour: BOARD_COLOURS.pcb
		});
	}
	for (const thing of standingOn(instance.kind)) {
		const [left, top, right, bottom] = thing.box;
		if (thing.round) {
			pieces.push({
				shape: 'cylinder',
				geometry: { radius: (right - left) / 2, height: thing.to - thing.from, sides: ROUND_SIDES },
				at: { position: [at.x + (left + right) / 2, PCB_TOP + (thing.from + thing.to) / 2, at.y + (top + bottom) / 2] },
				material: thing.material,
				colour: thing.colour
			});
			continue;
		}
		pieces.push({
			...slab(at.x + left, at.y + top, right - left, bottom - top, PCB_TOP + thing.from, PCB_TOP + thing.to, thing.colour),
			material: thing.material
		});
	}
	for (const light of shape.lights) {
		pieces.push({
			...slab(at.x + light.x - LIGHT.w / 2, at.y + light.y - LIGHT.d / 2, LIGHT.w, LIGHT.d, PCB_TOP, PCB_TOP + LIGHT.height, ledInk(light.colour)),
			material: 'lens',
			role: 'lens',
			light: light.name
		});
	}
	for (const run of headerRuns(instance)) {
		pieces.push(
			slab(
				at.x + run.x - PITCH / 2,
				at.y + run.y - PITCH / 2,
				run.count * PITCH,
				PITCH,
				PCB_TOP,
				SOCKET_TOP,
				BOARD_COLOURS.header
			)
		);
	}
	return pieces;
}

/** The part's sockets, each a mark on the top of its header. */
export function holderHoles(instance: Instance, at: Point): HoleSet {
	const all = sockets(instance);
	return {
		holder: instance.id,
		keys: all.map((socket) => holeKey(instance.id, socket.name)),
		points: all.map((socket) => [at.x + socket.at.x, SOCKET_TOP + SKIN, at.y + socket.at.y]),
		size: HOLE_SIZE
	};
}
