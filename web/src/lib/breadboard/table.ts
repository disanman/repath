/**
 * Where everything on a breadboard is drawn: the boards, the Uno beside them,
 * every hole and socket, and the parts' legs and bodies.
 *
 * A document stores boards by position and legs by hole. What it does not
 * store is where a board's Uno or a battery's body is, since only legs carry
 * meaning. They are laid out here instead, beside the first board, the way
 * they sit on a desk: the Uno to its left, batteries below it.
 *
 * Also the hit test that goes with it: the hole under a point.
 */

import type { Rect } from '../canvas/geometry';
import type { Instance, Point, Schematic } from '../schematic/model';
import { COLUMNS, HOLES, PITCH, holeAtOffset, holePoint, type Board } from './board';
import { socketsOf } from './footprints';
import { holeKey, type Breadboard, type LegEnd } from './lower';
import { holderShape, moduleOf } from './modules';

/** The plastic around the holes, from a board's top-left hole. */
export const BOARD_BODY: Readonly<Rect> = { x: -2 * PITCH, y: -1.5 * PITCH, w: (COLUMNS + 3) * PITCH, h: 20 * PITCH };

/** Clear table between a board and what sits beside it. */
const GAP = 3 * PITCH;

/** A millimetre on the table: a pitch is a tenth of an inch. */
const MM = PITCH / 2.54;

/** The size of a battery's body, a 9 V block lying flat: 48.5 mm by 26.5 mm, its real size beside a board at true scale. */
export const BATTERY_BODY = { w: 48.5 * MM, h: 26.5 * MM };

/** A 9 V block's two snaps, half an inch apart on its left end; a lead starts at each. */
export function batterySnaps(at: Point): { plus: Point; minus: Point } {
	const x = at.x - BATTERY_BODY.w / 2;
	return { plus: { x, y: at.y - 2.5 * PITCH }, minus: { x, y: at.y + 2.5 * PITCH } };
}

export interface Table {
	/** Every hole and socket where it is drawn, by `holeKey`. */
	holes: Map<string, Point>;
	/** Where each part that holds sockets (an Uno, a module) is centred. */
	holders: Map<string, Point>;
	/** Where each battery's body is centred. */
	batteries: Map<string, Point>;
	/** Each board, holder and battery body, apart: what the scene indexes, so empty table between them costs nothing. */
	areas: Rect[];
	/** What a fit should take in: all of `areas`. */
	bounds: Rect | null;
}

/** Where a header pin's socket is on a board-holding part: its pin, moved in from the edge by the lead. */
export function socketOffset(instance: Instance, socket: string): Point | null {
	const board = holderShape(instance.kind);
	const tip = board?.pins[socket];
	if (!board || !tip) return null;
	const sideways = Math.abs(tip.x) >= Math.abs(tip.y);
	const inward = sideways ? { x: -Math.sign(tip.x), y: 0 } : { x: 0, y: -Math.sign(tip.y) };
	return { x: tip.x + inward.x * board.lead, y: tip.y + inward.y * board.lead };
}

const union = (a: Rect | null, b: Rect): Rect => {
	if (!a) return b;
	const x = Math.min(a.x, b.x);
	const y = Math.min(a.y, b.y);
	return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** Lay out the table for a breadboard and the instances on it. */
export function layTable(schematic: Schematic, breadboard: Breadboard): Table {
	const holes = new Map<string, Point>();
	const holders = new Map<string, Point>();
	const batteries = new Map<string, Point>();
	const areas: Rect[] = [];

	for (const board of breadboard.boards) {
		for (const name of HOLES) holes.set(holeKey(board.id, name), holePoint(board, name)!);
		areas.push({ ...BOARD_BODY, x: board.x + BOARD_BODY.x, y: board.y + BOARD_BODY.y });
	}

	// Beside the first board, or about the origin with none.
	const first: Board = breadboard.boards[0] ?? { id: '', x: 0, y: 0, size: '830', rails: 'continuous' };
	const left = first.x + BOARD_BODY.x - GAP;
	const below = first.y + BOARD_BODY.y + BOARD_BODY.h + GAP;
	const middle = first.y + BOARD_BODY.y + BOARD_BODY.h / 2;

	const above = Math.min(first.y, ...breadboard.boards.map((board) => board.y)) + BOARD_BODY.y - GAP;
	const lattice = (x: number, y: number): Point => ({
		x: Math.round(x / PITCH) * PITCH,
		y: Math.round(y / PITCH) * PITCH
	});

	let stacked = 0;
	let across = 0;
	for (const instance of schematic.instances) {
		const shape = holderShape(instance.kind);
		if (!shape) continue;
		let at: Point;
		if (moduleOf(instance.kind)) {
			// In a row over the highest board, from its left, the sockets towards it.
			at = lattice(first.x + BOARD_BODY.x + across - shape.body.x, above - (shape.body.y + shape.body.h));
			across += shape.body.w + GAP;
		} else {
			// Its right edge a gap from the board, centred on it, one under another.
			at = lattice(left - (shape.body.x + shape.body.w), middle + stacked);
			stacked += shape.body.h + GAP;
		}
		holders.set(instance.id, at);
		for (const socket of socketsOf(instance)) {
			const offset = socketOffset(instance, socket)!;
			holes.set(holeKey(instance.id, socket), { x: at.x + offset.x, y: at.y + offset.y });
		}
		areas.push({ ...shape.body, x: at.x + shape.body.x, y: at.y + shape.body.y });
	}

	const placed = new Set(breadboard.placements.map((placement) => placement.part));
	let along = 0;
	for (const instance of schematic.instances) {
		if (instance.kind !== 'battery' || !placed.has(instance.id)) continue;
		const at = { x: first.x + along + BATTERY_BODY.w / 2, y: below + BATTERY_BODY.h / 2 };
		along += BATTERY_BODY.w + GAP;
		batteries.set(instance.id, at);
		areas.push({
			x: at.x - BATTERY_BODY.w / 2,
			y: at.y - BATTERY_BODY.h / 2,
			w: BATTERY_BODY.w,
			h: BATTERY_BODY.h
		});
	}

	const bounds = areas.reduce<Rect | null>(union, null);
	return { holes, holders, batteries, areas, bounds };
}

/** Where a leg or jumper end is drawn, or null for a hole that is not on the table. */
export function endPoint(table: Table, end: LegEnd): Point | null {
	if (!('on' in end)) return { x: end.x, y: end.y };
	return table.holes.get(holeKey(end.on, end.hole)) ?? null;
}

/**
 * The hole or socket under a point, by holder and name, or null. A board hole
 * is found by its lattice place, within half a pitch; a socket within the
 * same reach of where it is drawn.
 */
export function holeAt(
	table: Table,
	breadboard: Breadboard,
	point: Point
): { on: string; hole: string } | null {
	// The last board drawn is on top, so it is asked first.
	for (const board of [...breadboard.boards].reverse()) {
		const hole = holeAtOffset({ x: point.x - board.x, y: point.y - board.y });
		if (hole) return { on: board.id, hole };
	}
	for (const id of table.holders.keys()) {
		for (const [key, socket] of table.holes) {
			if (!key.startsWith(`${id}:`)) continue;
			if (Math.hypot(point.x - socket.x, point.y - socket.y) <= PITCH / 2) {
				return { on: id, hole: key.slice(id.length + 1) };
			}
		}
	}
	return null;
}

/** What hovering a point lights: the hole under it, and the net it is on, if any. */
export function hoverAt(
	table: Table,
	breadboard: Breadboard,
	holeNet: ReadonlyMap<string, number>,
	point: Point
): { on: string; hole: string; net: number | null } | null {
	const hole = holeAt(table, breadboard, point);
	if (!hole) return null;
	return { ...hole, net: holeNet.get(holeKey(hole.on, hole.hole)) ?? null };
}

/** Every hole and socket on a net, by `holeKey`: what is lit when it is hovered. */
export function holesOnNet(holeNet: ReadonlyMap<string, number>, net: number): Set<string> {
	const keys = new Set<string>();
	for (const [key, on] of holeNet) if (on === net) keys.add(key);
	return keys;
}
