/**
 * The space the 3D board is built in, and the only new facts it needs: how
 * high things are.
 *
 * Table coordinates are `(x, y)`, `y` down the screen. The scene uses the
 * same units, so nothing is scaled:
 *
 *     scene X = table x     to the right
 *     scene Z = table y     towards the viewer
 *     scene Y = height      up from the table, 0 on the table top
 *
 * No import of three.js: the flat code can read a height if it ever needs one.
 */

import type { Rect } from '../../canvas/geometry';
import type { Point } from '../../schematic/model';
import { PITCH } from '../board';
import type { Breadboard, LegEnd } from '../lower';
import { BOARD_BODY, endPoint, type Table } from '../table';

/** A point or a direction in the scene: x, height, z. */
export type Vec3 = readonly [number, number, number];

/** One millimetre, in scene units: a pitch is a tenth of an inch. */
export const MM = PITCH / 2.54;

/** The top of a breadboard, 8.5 mm thick, above the table. */
export const BOARD_TOP = 8.5 * MM;
/** The top of an Uno's circuit board, 1.6 mm thick. */
export const PCB_TOP = 1.6 * MM;
/** The top of an Uno's header sockets, 8.5 mm on its board. */
export const SOCKET_TOP = PCB_TOP + 8.5 * MM;

/** The places in a list of points, the farthest from an eye first: the order to draw things that are seen through. */
export function farthestFirst(points: readonly Vec3[], eye: Vec3): number[] {
	const away = points.map((p) => Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]));
	return points.map((_, i) => i).sort((a, b) => away[b] - away[a]);
}

/** A table point at a height, in the scene. */
export function toScene(point: Point, height = 0): Vec3 {
	return [point.x, height, point.y];
}

/** A scene point's place on the table. */
export function toTable(point: Vec3): Point {
	return { x: point[0], y: point[2] };
}

const inside = (r: Rect, p: Point) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

/** How high the surface under a table point is: a board's top, or the table. */
export function surfaceHeight(breadboard: Breadboard, point: Point): number {
	for (const board of breadboard.boards) {
		if (inside({ ...BOARD_BODY, x: board.x + BOARD_BODY.x, y: board.y + BOARD_BODY.y }, point)) return BOARD_TOP;
	}
	return 0;
}

/**
 * How high an end is: the top of the board its hole is in, the top of the
 * header its socket is in, or the surface under an end in the air.
 */
export function endHeight(breadboard: Breadboard, end: LegEnd): number {
	if (!('on' in end)) return surfaceHeight(breadboard, end);
	return breadboard.boards.some((board) => board.id === end.on) ? BOARD_TOP : SOCKET_TOP;
}

/** Where an end is in the scene, or null for a hole that is not on the table. */
export function endScenePoint(table: Table, breadboard: Breadboard, end: LegEnd): Vec3 | null {
	const at = endPoint(table, end);
	return at && toScene(at, endHeight(breadboard, end));
}
