/**
 * The 830-hole board as pieces: the plastic in two halves either side of the
 * centre channel, the channel's floor lower between them, the print on the
 * top faces, and the holes as flat marks.
 */

import { HOLES, PITCH, holeOffset, type Board } from '../../board';
import { BOARD_COLOURS, HOLE_SIZE } from '../../colours';
import { holeKey } from '../../lower';
import { BOARD_BODY } from '../../table';
import { SKIN, shadow, slab, type HoleSet, type Piece } from '../pieces';
import { BOARD_TOP, MM } from '../space';

/** The texture the print is painted to, once for every board. */
export const BOARD_PRINT = 'board-print';

/** The channel a chip straddles, between rows e and f, in pitches down from the top-left hole. */
export const CHANNEL = { from: 8.15, to: 8.85 };

/** How deep the channel is cut. */
const CHANNEL_DEPTH = 3 * MM;

/** How far the patch of shadow under a thing on the table reaches past it. */
export const SHADOW_MARGIN = 5 * MM;

export function boardPieces(board: Board): Piece[] {
	const x = board.x + BOARD_BODY.x;
	const top = board.y + BOARD_BODY.y;
	const { w, h } = BOARD_BODY;
	const cut = { from: board.y + CHANNEL.from * PITCH, to: board.y + CHANNEL.to * PITCH };
	const pieces: Piece[] = [
		shadow(x, top, w, h, SHADOW_MARGIN),
		slab(x, cut.from, w, cut.to - cut.from, 0, BOARD_TOP - CHANNEL_DEPTH, BOARD_COLOURS.channel)
	];
	// Each half, and its top face with the part of the print that is on it.
	for (const [from, to] of [
		[top, cut.from],
		[cut.to, top + h]
	]) {
		pieces.push(slab(x, from, w, to - from, 0, BOARD_TOP - SKIN, BOARD_COLOURS.plastic));
		pieces.push({
			shape: 'quad',
			geometry: {
				width: w,
				depth: to - from,
				texture: { name: BOARD_PRINT, region: [0, (from - top) / h, 1, (to - top) / h] }
			},
			at: { position: [x + w / 2, BOARD_TOP, (from + to) / 2] },
			material: 'print',
			colour: BOARD_COLOURS.plastic
		});
	}
	return pieces;
}

/** The board's 830 holes, each a mark on its top face. */
export function boardHoles(board: Board): HoleSet {
	return {
		holder: board.id,
		keys: HOLES.map((name) => holeKey(board.id, name)),
		points: HOLES.map((name) => {
			const offset = holeOffset(name)!;
			return [board.x + offset.x, BOARD_TOP + SKIN, board.y + offset.y];
		}),
		size: HOLE_SIZE
	};
}
