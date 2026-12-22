/**
 * The magnified view above a finger that is dragging an end.
 *
 * A fingertip hides the hole under it, and at an angle it hides the ones
 * behind too. So the board is drawn a second time into a small square above
 * the finger, from straight above the end, and larger. Where that square is
 * and what it frames are decided here, with no GPU; the stage draws it.
 */

import type { Vec2 } from '../../canvas/geometry';
import { PITCH } from '../board';

/** The side of the square, in screen pixels. */
export const INSET_SIZE = 112;
/** How far above the finger its middle is. */
const RISE = 86;
/** Screen pixels between two holes in it. */
const HOLE_GAP = 14;
/** The least it keeps from the edge of the view. */
const MARGIN = 4;

export interface InsetBox {
	/** The top left, in CSS pixels of the view. */
	x: number;
	y: number;
	size: number;
}

/** Where the square goes for a finger: above it, and below it where there is no room above. */
export function insetBox(finger: Vec2, view: { width: number; height: number }): InsetBox {
	const size = Math.min(INSET_SIZE, view.width - 2 * MARGIN, view.height - 2 * MARGIN);
	const above = finger.y - RISE - size / 2;
	const below = finger.y + RISE - size / 2;
	// A finger captured past the edge of the view still leaves the square inside it.
	const y = Math.min(Math.max(above >= MARGIN ? above : below, MARGIN), view.height - MARGIN - size);
	const x = Math.min(Math.max(finger.x - size / 2, MARGIN), view.width - MARGIN - size);
	return { x, y, size };
}

/** Half the side of what it frames, in table units. */
export function insetHalfExtent(box: InsetBox): number {
	return ((box.size / 2) * PITCH) / HOLE_GAP;
}
