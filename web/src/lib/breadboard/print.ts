/**
 * What is printed on a breadboard's plastic: the red and blue rail lines, the
 * `+` and `-` by them, the row letters and the column numbers.
 *
 * One function for both drawings of the board. The flat one paints it to the
 * screen at every zoom; the 3D one paints it once, to the texture of the
 * board's top face.
 */

import type { Vec2 } from '../canvas/geometry';
import type { Painter } from '../canvas/painter';
import { COLUMNS, PITCH, ROWS, holeOffset, type Board } from './board';
import { BOARD_COLOURS } from './colours';

/** How tall the print is, in world units. */
const PRINT_SIZE = 7;

/** How a view has its print. Seen at an angle it has to be larger and bolder to be read. */
export interface PrintLook {
	/** The largest the text gets, in screen pixels: on the screen it stops growing with the zoom, on a texture it does not. */
	maxSize?: number;
	/** How tall it is, in world units. */
	size?: number;
	weight?: string;
	/** Where the two lines of column numbers are, in pitches down from the top-left hole. */
	numbers?: readonly [number, number];
}

/** Paint a board's print. */
export function paintBoardPrint(
	painter: Painter,
	board: Pick<Board, 'x' | 'y'>,
	{ maxSize = Infinity, size = PRINT_SIZE, weight = '400', numbers = [2.15, 14.9] }: PrintLook = {}
): void {
	const at = (x: number, y: number): Vec2 => ({ x: board.x + x * PITCH, y: board.y + y * PITCH });
	const scale = painter.viewport.scale;

	// The rail lines, red by each + and blue by each -, over the length of the rails.
	const rails: Array<[number, string]> = [
		[-0.6, BOARD_COLOURS.minus],
		[1.55, BOARD_COLOURS.plus],
		[15.45, BOARD_COLOURS.plus],
		[17.6, BOARD_COLOURS.minus]
	];
	for (const [y, colour] of rails) painter.line(at(1.5, y), at(COLUMNS - 2.5, y), { color: colour, width: 1.5 * scale });

	const print = { size: Math.min(size * scale, maxSize), color: BOARD_COLOURS.print, baseline: 'middle' as const, minSize: 5, weight };
	for (const [line, row] of [
		[0, '-'],
		[1, '+'],
		[16, '+'],
		[17, '-']
	] as const) {
		painter.text(row === '-' ? '−' : '+', at(0, line), { ...print, color: row === '-' ? BOARD_COLOURS.minus : BOARD_COLOURS.plus });
	}
	for (const row of ROWS) {
		const line = holeOffset(`${row}1`)!.y / PITCH;
		painter.text(row, at(-1.2, line), print);
		painter.text(row, at(COLUMNS + 0.2, line), print);
	}
	for (let column = 1; column <= COLUMNS; column++) {
		if (column !== 1 && column % 5 !== 0) continue;
		for (const line of numbers) painter.text(String(column), at(column - 1, line), print);
	}
}
