/**
 * What the board's tools show while a gesture is in flight, as data: the part
 * as it would lie, the jumper being run, the ends that would be lit and which
 * of them a hole would refuse, and where a finger's inset is centred.
 *
 * The tools say *what* is previewed and the view says how it is drawn. The
 * flat board paints it with `drawPreview` below; the 3D board makes meshes of
 * it. Nothing here knows which.
 */

import type { Painter } from '../canvas/painter';
import { currentTheme } from '../schematic/draw';
import type { Instance, Point } from '../schematic/model';
import { PITCH } from './board';
import { BOARD_COLOURS, HOLE_SIZE, JUMPER_INK, drawPart, markEnd, type BreadboardView } from './draw';
import type { JumperColour, LegEnd, Placement } from './lower';
import type { Table } from './table';

/** An end that would be lit: the strip it is in, and whether the hole would refuse it. */
export interface PreviewEnd {
	end: LegEnd;
	/** The hole would refuse a leg or a jumper's end: lit in the danger colour. */
	refused: boolean;
}

export interface BoardPreview {
	/** A part as it would lie, over the legs it would have. */
	part?: {
		instance: Instance;
		placement: Placement;
		/**
		 * The table to draw it on, where it is not the board's own: a battery's
		 * body lies where a table with it in lays it out.
		 */
		table?: Table;
	};
	/**
	 * A jumper as it would lie, end to end through its bends. `replaces` is the
	 * jumper of the document it is a new place for, which a view that draws the
	 * real one too may leave out while this is held; `held` is the end the
	 * hand has, the first or the last of the path, which a view may draw lifted.
	 */
	jumper?: { path: readonly Point[]; colour: JumperColour; replaces?: string; held?: 'start' | 'end' };
	/** Where ends would go, each with whether a hole would refuse it. */
	ends: readonly PreviewEnd[];
	/**
	 * A finger is dragging an end: the point it is at, in the world, and the
	 * finger itself on the screen, in CSS pixels. A fingertip hides the hole
	 * under it, so the view shows those holes magnified, above the finger.
	 */
	inset?: { at: Point; finger: Point };
}

/** Holes drawn this many screen pixels apart in the inset. */
const INSET_PITCH = 14;
/** The inset's radius, and how far above the finger it sits, in screen pixels. */
const INSET_RADIUS = 46;
const INSET_RISE = 86;

/**
 * A magnified view of the holes under a finger, above it: a hole is too small
 * to see past the fingertip that is on it at most zooms.
 */
function drawInset(painter: Painter, table: Table, world: Point, screen: Point): void {
	const theme = currentTheme();
	const unit = painter.unit;
	const centre = painter.viewport.toWorld({ x: screen.x, y: screen.y - INSET_RISE });
	const radius = INSET_RADIUS * unit;
	const factor = (INSET_PITCH * unit) / PITCH;
	painter.circle(centre, radius, { color: BOARD_COLOURS.plastic }, { color: theme.accent, width: 1.5 });
	let nearest: { at: Point; d: number } | null = null;
	for (const at of table.holes.values()) {
		const d = Math.hypot(at.x - world.x, at.y - world.y);
		if (d * factor > radius - HOLE_SIZE * factor) continue;
		if (!nearest || d < nearest.d) nearest = { at, d };
		const side = HOLE_SIZE * factor;
		const x = centre.x + (at.x - world.x) * factor;
		const y = centre.y + (at.y - world.y) * factor;
		painter.rect({ x: x - side / 2, y: y - side / 2, w: side, h: side }, { color: BOARD_COLOURS.hole });
	}
	if (nearest && nearest.d <= PITCH / 2) {
		const side = HOLE_SIZE * factor * 1.8;
		const x = centre.x + (nearest.at.x - world.x) * factor;
		const y = centre.y + (nearest.at.y - world.y) * factor;
		painter.rect({ x: x - side / 2, y: y - side / 2, w: side, h: side }, undefined, { color: theme.accent, width: 2 });
	}
	painter.dot(centre, 2, { color: theme.accent });
}

/** A jumper being drawn or moved, as it will lie. */
function drawJumperPreview(painter: Painter, points: readonly Point[], colour: string): void {
	const scale = painter.viewport.scale;
	painter.polyline(points, { color: '#15181d', width: 6.5 * scale, alpha: 0.8 });
	painter.polyline(points, { color: colour, width: 4.5 * scale, alpha: 0.9 });
}

/** The flat board's way of showing a preview: the painter, over the board it is drawn on. */
export function drawPreview(painter: Painter, view: BreadboardView, preview: BoardPreview): void {
	if (preview.part) {
		const { instance, placement, table } = preview.part;
		drawPart(painter, table ? { ...view, table } : view, placement, instance);
	}
	if (preview.jumper) drawJumperPreview(painter, preview.jumper.path, JUMPER_INK[preview.jumper.colour]);
	for (const { end, refused } of preview.ends) markEnd(painter, view, end, refused ? view.theme.danger : view.theme.accent);
	if (preview.inset) drawInset(painter, view.table, preview.inset.at, preview.inset.finger);
}
