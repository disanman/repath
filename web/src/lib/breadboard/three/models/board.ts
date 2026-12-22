/**
 * The 830-hole board as pieces: moulded blocks either side of the centre
 * channel, each with its own power rail clipped to it, the channel's floor
 * lower between them, the foam they stand on, the tabs that join one board
 * to the next, the print on the top faces, and the holes.
 */

import { HOLES, PITCH, holeOffset, type Board } from '../../board';
import { BOARD_COLOURS, HOLE_SIZE } from '../../colours';
import { holeKey } from '../../lower';
import { BOARD_BODY } from '../../table';
import { INKS } from '../inks';
import { SKIN, shadow, slab, type HoleSet, type Piece } from '../pieces';
import { BOARD_TOP, MM } from '../space';

/** The texture the print is painted to, once for every board. */
export const BOARD_PRINT = 'board-print';

/** The channel a chip straddles, between rows e and f, in pitches down from the top-left hole. */
export const CHANNEL = { from: 8.15, to: 8.85 };

/** Where a power rail meets the block it is clipped to, between its line and the column numbers. */
export const SEAMS = [1.8, 15.2] as const;

/** How tall the print is, in world units: larger than on the flat board, as it is seen at an angle. */
export const BOARD_PRINT_SIZE = 10;

/** Where the column numbers are: between the last row of holes and the rounded edge of the seam. */
export const NUMBERS = [2.42, 14.58] as const;

/** How deep the channel is cut. */
const CHANNEL_DEPTH = 3 * MM;

/** The foam under a board, which shows as a thin strip round its foot. */
const FOAM = { height: 1 * MM, inset: 0.4 * MM };

/** How round a moulded edge is. Two of them make the groove of a seam. */
export const BOARD_BEVEL = 0.55 * MM;

/** The tabs a second board would clip to: how far out they stand, how wide they are there and at the board, and how high. */
const TAB = { out: 1.5 * MM, wide: 5 * MM, neck: 3.4 * MM, from: 2 * MM, to: 6.5 * MM };

/** How far the patch of shadow under a thing on the table reaches past it. */
export const SHADOW_MARGIN = 5 * MM;

/** A tab out of the board's left end or its front, wider at its outside so it holds. */
function tab(x: number, z: number, out: 'left' | 'front'): Piece {
	const { neck, wide } = TAB;
	const side = [
		{ along: -neck / 2, away: -0.2 * MM },
		{ along: -wide / 2, away: TAB.out },
		{ along: wide / 2, away: TAB.out },
		{ along: neck / 2, away: -0.2 * MM }
	];
	return {
		shape: 'extrude',
		geometry: {
			outline: side.map(({ along, away }) => (out === 'left' ? { x: -away, y: along } : { x: along, y: away })),
			depth: TAB.to - TAB.from
		},
		at: { position: [x, TAB.from, z] },
		material: 'plastic',
		colour: BOARD_COLOURS.plastic
	};
}

export function boardPieces(board: Board): Piece[] {
	const x = board.x + BOARD_BODY.x;
	const top = board.y + BOARD_BODY.y;
	const { w, h } = BOARD_BODY;
	const at = (pitches: number) => board.y + pitches * PITCH;
	const foot = FOAM.inset;
	const pieces: Piece[] = [
		shadow(x, top, w, h, SHADOW_MARGIN),
		slab(x + foot, top + foot, w - 2 * foot, h - 2 * foot, 0, FOAM.height + BOARD_BEVEL, INKS.foam),
		slab(x + BOARD_BEVEL, at(CHANNEL.from) - MM, w - 2 * BOARD_BEVEL, (CHANNEL.to - CHANNEL.from) * PITCH + 2 * MM, FOAM.height, BOARD_TOP - CHANNEL_DEPTH, BOARD_COLOURS.channel)
	];
	// Each block, and its top face with the part of the print that is on it.
	for (const [from, to] of [
		[top, at(SEAMS[0])],
		[at(SEAMS[0]), at(CHANNEL.from)],
		[at(CHANNEL.to), at(SEAMS[1])],
		[at(SEAMS[1]), top + h]
	]) {
		pieces.push(slab(x, from, w, to - from, FOAM.height, BOARD_TOP - SKIN, BOARD_COLOURS.plastic, BOARD_BEVEL));
		const face = { x: x + BOARD_BEVEL, y: from + BOARD_BEVEL, w: w - 2 * BOARD_BEVEL, h: to - from - 2 * BOARD_BEVEL };
		pieces.push({
			shape: 'quad',
			geometry: {
				width: face.w,
				depth: face.h,
				texture: { name: BOARD_PRINT, region: [(face.x - x) / w, (face.y - top) / h, (face.x + face.w - x) / w, (face.y + face.h - top) / h] }
			},
			at: { position: [face.x + face.w / 2, BOARD_TOP, face.y + face.h / 2] },
			material: 'print',
			colour: BOARD_COLOURS.plastic
		});
	}
	for (const z of [at(4), at(13)]) pieces.push(tab(x, z, 'left'));
	for (const along of [0.15, 0.5, 0.85]) pieces.push(tab(x + w * along, top + h, 'front'));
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
