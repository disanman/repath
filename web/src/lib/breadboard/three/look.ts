/**
 * What a pick says about the 3D board: the hole it is on, for the readout,
 * and what a click on it selects. The pointer's work is `editor.ts`, which
 * gives the board's own tools these picks.
 */

import type { Pick } from '../edit';
import type { Breadboard, LegEnd } from '../lower';

/** The hole an end is in, or null for one in the air. */
const holeOf = (end: LegEnd | undefined) => (end && 'on' in end ? { on: end.on, hole: end.hole } : null);

/**
 * The hole a pick says the pointer is on: the hole itself, or the one a leg
 * or a jumper's end is in. A body or a wire in front of the board hides the
 * holes behind it, so it names none, and an end with something in front of
 * it names none either: `hidden` says so.
 */
export function holeUnder(pick: Pick | null, breadboard: Breadboard, hidden = false): { on: string; hole: string } | null {
	if (!pick || hidden) return null;
	if (pick.kind === 'hole') return pick.end;
	if (pick.kind === 'leg') return holeOf(breadboard.placements.find((p) => p.part === pick.part)?.legs[pick.leg]);
	if (pick.kind === 'jumper-end') return holeOf(breadboard.jumpers.find((j) => j.id === pick.jumper)?.[pick.end]);
	return null;
}

/** What a click on a pick selects: the part a leg or a body is of, the jumper an end, a bend or a wire is of. */
export function selectionOf(pick: Pick | null): string[] {
	if (!pick || pick.kind === 'hole') return [];
	return pick.kind === 'leg' || pick.kind === 'part' ? [pick.part] : [pick.jumper];
}
