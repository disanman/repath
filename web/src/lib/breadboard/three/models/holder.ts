/**
 * A part that holds sockets, as an Uno does, as pieces: its circuit board
 * raised from the outline the flat view draws, and a header standing on it
 * over each run of sockets.
 */

import type { Vec2 } from '../../../canvas/geometry';
import { chipOf, type Instance, type Point } from '../../../schematic/model';
import { PITCH } from '../../board';
import { BOARD_COLOURS, HOLE_SIZE } from '../../colours';
import { socketsOf } from '../../footprints';
import { holeKey } from '../../lower';
import { socketOffset } from '../../table';
import { SKIN, slab, type HoleSet, type Piece } from '../pieces';
import { PCB_TOP, SOCKET_TOP } from '../space';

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

export function holderPieces(instance: Instance, at: Point): Piece[] {
	const shape = chipOf(instance.kind)?.board;
	if (!shape) return [];
	const outline = outlineOf(shape.art.strokes[0] ?? '');
	const pieces: Piece[] = [];
	if (outline.length >= 3) {
		pieces.push({
			shape: 'extrude',
			geometry: { outline, depth: PCB_TOP },
			at: { position: [at.x, 0, at.y] },
			material: 'plastic',
			colour: BOARD_COLOURS.pcb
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
