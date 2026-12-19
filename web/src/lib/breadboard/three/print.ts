/**
 * The textures the 3D board paints once and keeps: a board's print, with the
 * strokes the flat view paints, on the plastic's own colour.
 */

import { Painter } from '../../canvas/painter';
import { Viewport } from '../../canvas/viewport';
import { BOARD_COLOURS } from '../colours';
import { paintBoardPrint } from '../print';
import { BOARD_BODY } from '../table';

/** Pixels to a world unit, where the texture's width allows it. */
const DETAIL = 4;
/** The widest a texture is made. */
export const TEXTURE_LIMIT = 4096;

/** The top of a board, print and plastic, over the whole of `BOARD_BODY`. */
export function boardPrintCanvas(limit = TEXTURE_LIMIT): HTMLCanvasElement {
	const scale = Math.min(DETAIL, limit / BOARD_BODY.w);
	const canvas = document.createElement('canvas');
	canvas.width = Math.round(BOARD_BODY.w * scale);
	canvas.height = Math.round(BOARD_BODY.h * scale);
	const viewport = new Viewport();
	viewport.scale = scale;
	viewport.x = -BOARD_BODY.x * scale;
	viewport.y = -BOARD_BODY.y * scale;
	const painter = new Painter(canvas.getContext('2d')!, viewport);
	painter.begin(1);
	painter.rect(BOARD_BODY, { color: BOARD_COLOURS.plastic });
	paintBoardPrint(painter, { x: 0, y: 0 });
	return canvas;
}
