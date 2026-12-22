/**
 * A part that holds sockets, as an Uno does, as pieces: its circuit board
 * raised from the outline the flat view draws, with that drawing printed on
 * it, a header over each run of sockets with its pins' names on its side,
 * what stands on the board, and the board's own lights.
 */

import type { Rect, Vec2 } from '../../../canvas/geometry';
import { isUnused } from '../../../schematic/chips';
import { chipOf, type Instance, type Point } from '../../../schematic/model';
import { PITCH } from '../../board';
import { BOARD_COLOURS, HOLE_SIZE, lensInk } from '../../colours';
import { socketsOf } from '../../footprints';
import { holeKey } from '../../lower';
import { holderShape, moduleOf } from '../../modules';
import { socketOffset } from '../../table';
import { SKIN, moved, shadow, slab, upright, type HoleSet, type Piece, type PieceTexture } from '../pieces';
import { MM, PCB_TOP, SOCKET_TOP } from '../space';
import { SHADOW_MARGIN } from './board';
import { MODULE_STANDING } from './modules';
import { UNO_STANDING, type Standing } from './uno';

/** The texture a board's print is painted to, by the kind of board. */
export const holderPrint = (kind: string) => `holder-print/${kind}`;

/** What stands on each kind of board, by the chip's id. */
const STANDING: Readonly<Record<string, readonly Standing[]>> = { ArduinoUno: UNO_STANDING };

/** What stands on a board of this kind, besides its headers. */
export function standingOn(kind: string): readonly Standing[] {
	const id = chipOf(kind)?.id ?? '';
	if (Object.hasOwn(STANDING, id)) return STANDING[id];
	return Object.hasOwn(MODULE_STANDING, kind) ? MODULE_STANDING[kind] : [];
}

/** How round a header's edges are. */
const HEADER_BEVEL = 0.25 * MM;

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

/** The blocks those runs are moulded in: each run, and with it any place beside it that has no socket, as the power header's first. */
export function headerBlocks(instance: Instance): Array<{ x: number; y: number; count: number }> {
	const blank = holderSheet(instance.kind).rows.flatMap(({ y, names }) => names.filter(({ name }) => isUnused(name)).map(({ x }) => ({ x, y })));
	return headerRuns(instance).map((run) => {
		const block = { ...run };
		const at = (x: number) => blank.some((place) => place.y === run.y && Math.abs(place.x - x) < 1e-6);
		while (at(block.x - PITCH)) {
			block.x -= PITCH;
			block.count += 1;
		}
		while (at(block.x + block.count * PITCH)) block.count += 1;
		return block;
	});
}

/** The outline of a kind of board, from its art, about its centre; empty for a part that is not one. */
export function holderOutline(kind: string): Vec2[] {
	const outline = outlineOf(holderShape(kind)?.art.strokes[0] ?? '');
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

/** The holes through a kind of board that a screw goes in: the circles its art draws with nothing standing on them. */
export function mountingHoles(kind: string): Array<{ x: number; y: number; radius: number }> {
	const covered = (x: number, y: number) => standingOn(kind).some(({ box }) => x > box[0] && x < box[2] && y > box[1] && y < box[3]);
	return (holderShape(kind)?.art.strokes ?? []).flatMap((stroke) => {
		// A circle in the art is two half turns from one side of it and back, and no more than that.
		const n = /^M(\S+) (\S+) A(\S+) \3 0 0 0 (\S+) \2 A\3 \3 0 0 0 \1 \2$/.exec(stroke)?.slice(1).map(Number);
		return n && !covered((n[0] + n[3]) / 2, n[1]) ? [{ x: (n[0] + n[3]) / 2, y: n[1], radius: n[2] }] : [];
	});
}

/** A place in a row of sockets: which pin, and what is printed by it. */
export interface PinName {
	name: string;
	x: number;
	text: string;
	/** How far along its strip it is printed, from the left of someone who reads it: on the far side a row runs the other way. */
	along: number;
}

/** A row's pin names, printed to go on the outside of its headers: how tall that strip is. */
export const NAME_STRIP = 34;

/**
 * What a kind of board's texture has on it, one above another: the top of the
 * circuit board, then for each row of sockets a strip of its pins' names.
 */
export function holderSheet(kind: string): { top: Rect; rows: Array<{ y: number; names: PinName[] }>; height: number } {
	const shape = holderShape(kind);
	const outline = holderOutline(kind);
	const top = outline.length > 0 ? boundsOf(outline) : { x: 0, y: 0, w: 1, h: 1 };
	const rows = new Map<number, PinName[]>();
	for (const [name, tip] of Object.entries(shape?.pins ?? {})) {
		const y = tip.y - Math.sign(tip.y) * (shape?.lead ?? 0);
		const along = y > 0 ? tip.x - top.x : top.x + top.w - tip.x;
		rows.set(y, [...(rows.get(y) ?? []), { name, x: tip.x, text: shape?.silkscreen[name] ?? '', along }]);
	}
	return { top, rows: [...rows].map(([y, names]) => ({ y, names })), height: top.h + rows.size * NAME_STRIP };
}

/** The outside of a run of sockets, with its pins' names on it: what is printed on the board by them is behind it from there. */
function nameStrip(instance: Instance, run: { x: number; y: number; count: number }): Piece[] {
	const sheet = holderSheet(instance.kind);
	const row = sheet.rows.findIndex((r) => r.y === run.y);
	if (row < 0) return [];
	const side = Math.sign(run.y) || 1;
	const width = run.count * PITCH - 2 * HEADER_BEVEL;
	const left = run.x - PITCH / 2 + HEADER_BEVEL;
	const v = (strip: number) => (sheet.top.h + strip * NAME_STRIP) / sheet.height;
	// Its left edge as it is read, along the strip as `PinName.along` is. Never read backwards: that mirrors the letters.
	const start = side > 0 ? left - sheet.top.x : sheet.top.x + sheet.top.w - left - width;
	const texture: PieceTexture = {
		name: holderPrint(instance.kind),
		region: [start / sheet.top.w, v(row), (start + width) / sheet.top.w, v(row + 1)]
	};
	return [
		{
			shape: 'quad',
			geometry: { width, depth: NAME_STRIP, texture },
			at: { position: [left + width / 2, SOCKET_TOP - HEADER_BEVEL - NAME_STRIP / 2, run.y + side * (PITCH / 2 + 0.05 * MM)], quaternion: upright(0, side) },
			material: 'print',
			colour: BOARD_COLOURS.header
		}
	];
}

/** Points round a screw hole. */
const HOLE_SIDES = 12;

export function holderPieces(instance: Instance, at: Point): Piece[] {
	const shape = holderShape(instance.kind);
	if (!shape) return [];
	const outline = holderOutline(instance.kind);
	const pieces: Piece[] = [];
	if (outline.length >= 3) {
		const box = boundsOf(outline);
		const holes = mountingHoles(instance.kind).map(({ x, y, radius }) =>
			Array.from({ length: HOLE_SIDES }, (_, i) => {
				const angle = (i / HOLE_SIDES) * 2 * Math.PI;
				return { x: x + radius * Math.cos(angle), y: y + radius * Math.sin(angle) };
			})
		);
		const sheet = holderSheet(instance.kind);
		pieces.push(shadow(at.x + box.x, at.y + box.y, box.w, box.h, SHADOW_MARGIN));
		pieces.push({
			shape: 'extrude',
			geometry: {
				outline,
				depth: PCB_TOP,
				...(holes.length > 0 ? { holes } : {}),
				texture: { name: holderPrint(instance.kind), region: [0, 0, 1, sheet.top.h / sheet.height] }
			},
			at: { position: [at.x, 0, at.y] },
			material: 'print',
			colour: moduleOf(instance.kind)?.colour ?? BOARD_COLOURS.pcb
		});
	}
	for (const thing of standingOn(instance.kind)) for (const piece of thing.pieces) pieces.push(moved(piece, [at.x, PCB_TOP, at.y]));
	for (const light of shape.lights) {
		pieces.push({
			...slab(at.x + light.x - LIGHT.w / 2, at.y + light.y - LIGHT.d / 2, LIGHT.w, LIGHT.d, PCB_TOP, PCB_TOP + LIGHT.height, lensInk(light.colour), 0.12 * MM),
			material: 'lens',
			role: 'lens',
			light: light.name
		});
	}
	for (const run of headerBlocks(instance)) {
		pieces.push(slab(at.x + run.x - PITCH / 2, at.y + run.y - PITCH / 2, run.count * PITCH, PITCH, PCB_TOP, SOCKET_TOP, BOARD_COLOURS.header, HEADER_BEVEL));
		for (const strip of nameStrip(instance, run)) pieces.push(moved(strip, [at.x, 0, at.y]));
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
