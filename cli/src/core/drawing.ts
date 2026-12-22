/**
 * A circuit painted by the app's own drawing code, on whatever canvas is given.
 *
 * Nothing here knows how a canvas is made: that is the host's to say.
 */

import { drawBreadboard, drawModules, drawTable } from '$lib/breadboard/draw';
import { COLUMNS, holeOffset, PITCH } from '$lib/breadboard/board';
import { layTable } from '$lib/breadboard/table';
import { rectFromBounds, type Rect } from '$lib/canvas/geometry';
import { Painter } from '$lib/canvas/painter';
import { Viewport } from '$lib/canvas/viewport';
import { drawSchematic } from '$lib/schematic/draw';
import { junctionDots } from '$lib/schematic/nets';
import { instanceBounds, wireBounds } from '$lib/schematic/scene';
import { CANVAS_PALETTE } from '$lib/theme';
import type { Circuit } from './circuit';

/** Room around the circuit, for names and values that stand outside a part's box. */
const MARGIN = 50;
/** Columns of bare board left to the right of the last thing on it. */
const SPARE = 4;
/** Pixels to a world unit, at most: a circuit of two parts is not blown up to fill a page. */
const CLOSEST = 2.5;

export interface Page {
	width: number;
	height: number;
	paint(context: CanvasRenderingContext2D): void;
}

/** A picture of a circuit, no wider and no higher than `size`. */
export function pictureOf(circuit: Circuit, size: { width: number; height: number }): Page {
	const { schematic, breadboard } = circuit.opened;
	const table = breadboard && layTable(schematic, breadboard);
	const area = table ? boardArea(circuit, table.areas) : union([...schematic.instances.map(instanceBounds), ...schematic.wires.map(wireBounds)]);
	const box = rectFromBounds(area.x - MARGIN, area.y - MARGIN, area.x + area.w + MARGIN, area.y + area.h + MARGIN);
	const scale = Math.min(size.width / box.w, size.height / box.h, CLOSEST);
	const [width, height] = [Math.ceil(box.w * scale), Math.ceil(box.h * scale)];

	return {
		width,
		height,
		paint(context) {
			const viewport = new Viewport();
			// A long circuit is drawn smaller than the editor would let it be.
			viewport.limits = { minScale: 0, maxScale: Infinity };
			Object.assign(viewport, { scale, x: -box.x * scale, y: -box.y * scale });
			const painter = new Painter(context, viewport);
			const visible = viewport.visibleBounds({ width, height });
			painter.begin(1);
			drawTable(painter, CANVAS_PALETTE, visible);
			if (breadboard && table && circuit.board) {
				const board = {
					schematic,
					breadboard,
					table,
					theme: CANVAS_PALETTE,
					holeNet: circuit.board.holeNet,
					hoverNet: null,
					faultNets: new Set<number>(),
					faultParts: new Set<string>(),
					mistakes: circuit.board.mistakes
				};
				drawBreadboard(painter, board);
				drawModules(painter, board, null);
				return;
			}
			drawSchematic(
				painter,
				{
					schematic,
					theme: CANVAS_PALETTE,
					selection: new Set(),
					hoverNet: null,
					netOfPoint: circuit.compiled.connectivity.netOfPoint,
					probeColours: new Map(),
					junctions: junctionDots(schematic)
				},
				visible
			);
		}
	};
}

function union(areas: readonly Rect[]): Rect {
	if (areas.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
	return rectFromBounds(
		Math.min(...areas.map((r) => r.x)),
		Math.min(...areas.map((r) => r.y)),
		Math.max(...areas.map((r) => r.x + r.w)),
		Math.max(...areas.map((r) => r.y + r.h))
	);
}

/** All of the table, less the bare right-hand end of a lone board: what is on it can then be drawn larger. */
function boardArea({ opened }: Circuit, areas: readonly Rect[]): Rect {
	const { boards, placements, jumpers } = opened.breadboard!;
	const all = union(areas);
	if (boards.length !== 1) return all;
	const ends = [...placements.flatMap((p) => Object.values(p.legs)), ...jumpers.flatMap((j) => [j.from, j.to, ...(j.bends ?? [])])];
	const xs = ends.map((end) => {
		if (!('on' in end)) return end.x;
		const at = end.on === boards[0].id ? holeOffset(end.hole) : null;
		return at ? boards[0].x + at.x : -Infinity;
	});
	const right = Math.max(boards[0].x + 12 * PITCH, ...xs) + SPARE * PITCH;
	// The next areas are the Uno, on the left, and batteries, below.
	const others = union(areas.slice(1));
	const edge = Math.max(right, areas.length > 1 ? others.x + others.w : -Infinity);
	return edge < boards[0].x + COLUMNS * PITCH ? { ...all, w: edge - all.x } : all;
}
