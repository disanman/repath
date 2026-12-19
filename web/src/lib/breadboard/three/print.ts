/**
 * The textures the 3D board paints once and keeps: a breadboard's print, and
 * the print of a circuit board such as an Uno's, each with the strokes the
 * flat view paints, on the colour of what they are printed on.
 */

import { Painter } from '../../canvas/painter';
import { Viewport } from '../../canvas/viewport';
import { labelPlacement } from '../../schematic/draw';
import { chipOf } from '../../schematic/model';
import { symbolGeometry } from '../../schematic/symbols';
import { BOARD_COLOURS } from '../colours';
import { paintBoardPrint } from '../print';
import { BOARD_BODY } from '../table';
import type { Rect } from '../../canvas/geometry';
import { boundsOf, holderOutline } from './models/holder';

/** Pixels to a world unit, where the texture's width allows it. */
const DETAIL = 4;
/** The widest a texture is made. */
export const TEXTURE_LIMIT = 4096;

/** A canvas over a rectangle of the table, and a painter in table units on it. */
function sheet(over: Rect, limit: number): { canvas: HTMLCanvasElement; painter: Painter } {
	const scale = Math.min(DETAIL, limit / over.w, limit / over.h);
	const canvas = document.createElement('canvas');
	canvas.width = Math.round(over.w * scale);
	canvas.height = Math.round(over.h * scale);
	const viewport = new Viewport();
	viewport.scale = scale;
	viewport.x = -over.x * scale;
	viewport.y = -over.y * scale;
	const painter = new Painter(canvas.getContext('2d')!, viewport);
	painter.begin(1);
	return { canvas, painter };
}

/** The top of a board, print and plastic, over the whole of `BOARD_BODY`. */
export function boardPrintCanvas(limit = TEXTURE_LIMIT): HTMLCanvasElement {
	const { canvas, painter } = sheet(BOARD_BODY, limit);
	painter.rect(BOARD_BODY, { color: BOARD_COLOURS.plastic });
	paintBoardPrint(painter, { x: 0, y: 0 });
	return canvas;
}

/**
 * The top of a circuit board of a kind, over the box around its outline:
 * the art the flat view draws and what is printed by each socket, in the
 * colour of silkscreen on the board's own colour.
 */
export function holderPrintCanvas(kind: string, limit = TEXTURE_LIMIT): HTMLCanvasElement {
	const outline = holderOutline(kind);
	const over = outline.length > 0 ? boundsOf(outline) : { x: 0, y: 0, w: 1, h: 1 };
	const { canvas, painter } = sheet(over, limit);
	painter.rect(over, { color: BOARD_COLOURS.pcb });
	const art = chipOf(kind)?.board?.art;
	if (!art) return canvas;
	const ink = { color: BOARD_COLOURS.silk };
	const scale = painter.viewport.scale;
	for (const stroke of art.strokes) painter.strokePath(new Path2D(stroke), { ...ink, width: 1.5 * scale });
	for (const fill of art.fills) painter.fillPath(new Path2D(fill), ink);
	for (const label of symbolGeometry(kind).labels) {
		painter.text(label.text, label, { size: (label.size ?? 11) * scale, ...ink, ...labelPlacement(label.anchor, 0) });
	}
	return canvas;
}
