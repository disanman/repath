/**
 * What the pointer does on the 3D board while it is only looked at: a hole
 * under it lights its net and says what it is, and a click picks a part or
 * a jumper, so the inspector shows it.
 *
 * Nothing here moves, plugs, places or deletes anything. Kept apart from the
 * component and from the app, as the flat board's hover tool is, so it can
 * be driven with picks made by hand.
 */

import type { Point } from '../../schematic/model';
import type { Pick } from '../edit';
import type { Hovered } from '../hover';
import { holeKey, type Breadboard, type LegEnd } from '../lower';
import type { Picked } from './pick';

export interface LookSource {
	/** What is under a point of the view, in CSS pixels from its corner; null with no board. */
	pick(screen: Point): Picked | null;
	/** The board as it is now; null with none. */
	board(): { breadboard: Breadboard; holeNet: ReadonlyMap<string, number> } | null;
	/** Called when what is under the pointer changes, and with null when it leaves. */
	hover(hovered: Hovered | null): void;
	/** A click picked these: a part or a jumper by id, or nothing. */
	select(ids: string[]): void;
}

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

export interface LookTool {
	/** The pointer is at a point of the view, with no button held. */
	move(screen: Point): void;
	/** A press and a release at one point. */
	click(screen: Point): void;
	/** The pointer left the view, or the view moved under it. */
	leave(): void;
}

export function createLookTool(source: LookSource): LookTool {
	let last: string | null = null;
	const set = (hovered: Hovered | null) => {
		const key = hovered && holeKey(hovered.on, hovered.hole);
		// Every move over a hole, so the readout follows the pointer; nothing is said twice about no hole.
		if (hovered || key !== last) source.hover(hovered);
		last = key;
	};
	return {
		move(screen) {
			const board = source.board();
			const picked = board && source.pick(screen);
			const hole = board && picked ? holeUnder(picked.pick, board.breadboard, picked.hidden) : null;
			set(hole && board ? { ...hole, net: board.holeNet.get(holeKey(hole.on, hole.hole)) ?? null, screen } : null);
		},
		click(screen) {
			source.select(selectionOf(source.pick(screen)?.pick ?? null));
		},
		leave() {
			set(null);
		}
	};
}
