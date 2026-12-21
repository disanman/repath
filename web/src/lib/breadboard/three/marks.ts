/**
 * What the 3D board marks: the strips and sockets of a net as thin raised
 * frames, a selected part as a frame on what it sits on, and the colours a
 * marked thing is tinted with.
 *
 * What is marked is decided where the flat view decides it. Only the marks
 * differ: a frame that reads from above and from an angle, in place of an
 * outline in the plane of the screen.
 */

import type { Rect } from '../../canvas/geometry';
import { PITCH, STRIPS, holeOffset } from '../board';
import { holeKey, type Breadboard } from '../lower';
import type { Table } from '../table';
import { SKIN, type Piece } from './pieces';
import type { BoardScene } from './scene';
import { BOARD_TOP, MM, SOCKET_TOP } from './space';

/** How wide a frame's line is, how high it stands, and how far it is from what it is round. */
export const FRAME = { line: 0.12 * PITCH, height: 0.4 * MM, pad: 0.42 * PITCH };

/** A colour as red, green and blue, 0 to 255; null for one that is neither `#rgb`, `#rrggbb` nor `rgb()`. */
export function parseColour(colour: string): [number, number, number] | null {
	const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim());
	if (hex) {
		const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join('') : hex[1];
		return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as [number, number, number];
	}
	const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/i.exec(colour.trim());
	return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** A colour part of the way to another; the first as it is where either cannot be read. */
export function mixColour(from: string, to: string, amount: number): string {
	const a = parseColour(from);
	const b = parseColour(to);
	if (!a || !b) return from;
	const part = (i: number) =>
		Math.round(a[i] + (b[i] - a[i]) * amount)
			.toString(16)
			.padStart(2, '0');
	return `#${part(0)}${part(1)}${part(2)}`;
}

/** A frame of four thin bars round a rectangle of the table, standing on a height. */
export function frame(rect: Rect, on: number, colour: string): Piece[] {
	const { line, height } = FRAME;
	const y = on + height / 2;
	const bar = (x: number, z: number, w: number, d: number): Piece => ({
		shape: 'box',
		geometry: { size: [w, height, d] },
		at: { position: [x + w / 2, y, z + d / 2] },
		material: 'mark',
		colour
	});
	return [
		bar(rect.x - line, rect.y - line, rect.w + 2 * line, line),
		bar(rect.x - line, rect.y + rect.h, rect.w + 2 * line, line),
		bar(rect.x - line, rect.y, line, rect.h),
		bar(rect.x + rect.w, rect.y, line, rect.h)
	];
}

/**
 * A frame round every strip of every board that is on a net, and round every
 * socket on it: what is connected to the hole under the pointer.
 */
export function netFrames(
	breadboard: Breadboard,
	table: Table,
	holeNet: ReadonlyMap<string, number>,
	net: number,
	colour: string
): Piece[] {
	const pieces: Piece[] = [];
	const { pad } = FRAME;
	for (const board of breadboard.boards) {
		for (const strip of STRIPS) {
			if (holeNet.get(holeKey(board.id, strip.holes[0])) !== net) continue;
			const first = holeOffset(strip.holes[0])!;
			const last = holeOffset(strip.holes[strip.holes.length - 1])!;
			const rect = {
				x: board.x + Math.min(first.x, last.x) - pad,
				y: board.y + Math.min(first.y, last.y) - pad,
				w: Math.abs(last.x - first.x) + 2 * pad,
				h: Math.abs(last.y - first.y) + 2 * pad
			};
			pieces.push(...frame(rect, BOARD_TOP, colour));
		}
	}
	for (const id of table.holders.keys()) {
		for (const [key, at] of table.holes) {
			if (!key.startsWith(`${id}:`) || holeNet.get(key) !== net) continue;
			pieces.push(...frame({ x: at.x - pad, y: at.y - pad, w: 2 * pad, h: 2 * pad }, SOCKET_TOP, colour));
		}
	}
	return pieces;
}

/** The holes and sockets on a net, by `holeKey`, each in the mark's colour. */
export function netHoles(holeNet: ReadonlyMap<string, number>, net: number, colour: string): Map<string, string> {
	const colours = new Map<string, string>();
	for (const [key, on] of holeNet) if (on === net) colours.set(key, colour);
	return colours;
}

/** How far a selected part's frame stands off its body: as on the flat board. */
const BODY_PAD = 0.2 * PITCH;

/** A frame round a body's bounds, on the surface the body sits on. */
export function bodyFrame(bounds: Rect, on: number, colour: string): Piece[] {
	const rect = { x: bounds.x - BODY_PAD, y: bounds.y - BODY_PAD, w: bounds.w + 2 * BODY_PAD, h: bounds.h + 2 * BODY_PAD };
	return frame(rect, on + SKIN, colour);
}

/** How far a marked body is tinted to the mark's colour, and how much thicker a marked wire is drawn. */
export const TINT = 0.25;
export const THICKER = 1.3;

/** A thing's pieces as they are drawn when it is marked: tinted, and its wires thicker. */
export function markedPieces(pieces: readonly Piece[], colour: string): Piece[] {
	return pieces.map((piece): Piece => {
		if (piece.material === 'shadow' || piece.material === 'mark') return piece;
		const tinted = mixColour(piece.colour, colour, TINT);
		if (piece.shape === 'tube') return { ...piece, colour: tinted, geometry: { ...piece.geometry, radius: piece.geometry.radius * THICKER } };
		// A painted face keeps its paint: it is tinted over it.
		const painted = (piece.shape === 'extrude' || piece.shape === 'quad') && piece.geometry.texture;
		return painted ? { ...piece, colour: tinted, tint: colour } : { ...piece, colour: tinted };
	});
}

/** A scene with the things of some ids drawn as marked; the scene itself where none of them is in it. */
export function markScene(scene: BoardScene, ids: ReadonlySet<string>, colour: string): BoardScene {
	if (!scene.items.some((item) => item.kind !== 'board' && ids.has(item.id))) return scene;
	return {
		...scene,
		items: scene.items.map((item) =>
			item.kind !== 'board' && ids.has(item.id) ? { ...item, pieces: markedPieces(item.pieces, colour) } : item
		)
	};
}
