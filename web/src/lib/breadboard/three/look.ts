/**
 * What the pointer does on the 3D board while it is only looked at: a hole
 * under it lights its net and says what it is, and a click picks a part or
 * a jumper, so the inspector shows it.
 *
 * During a run it operates the part instead, as the schematic drawn from a
 * board does: a push button is held while pressed, and a pot is turned by a
 * drag up or down, or by the wheel.
 *
 * Nothing here moves, plugs, places or deletes anything. Kept apart from the
 * component and from the app, as the flat board's hover tool is, so it can
 * be driven with picks made by hand.
 */

import { knobOf, type Instance, type Point } from '../../schematic/model';
import { dragTo, rangeOf, wheelTo } from '../../ui/knob/knob';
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
	/** Whether a run is on, so hands go on the controls. */
	operating(): boolean;
	/** The part of an id, as it is now. */
	part(id: string): Instance | undefined;
	/** Hold a push button down, and let it go. */
	press(id: string): void;
	release(): void;
	/** Turn a knob to a value; `first` starts the turn. Returns why it was refused, or null. */
	turn(id: string, key: string, value: number, first: boolean): string | null;
}

/** The part a pick is of: its body or one of its legs. */
const partOf = (pick: Pick | null) => (pick && (pick.kind === 'part' || pick.kind === 'leg') ? pick.part : null);

type Gesture =
	| { mode: 'idle' }
	| { mode: 'press' }
	| { mode: 'turn'; part: string; key: string; from: number; y: number; min: number; max: number; first: boolean };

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
	/**
	 * A press. True when it took hold of a control of a running circuit: the
	 * gesture is the control's until `up`, and the camera leaves it alone.
	 */
	down(screen: Point): boolean;
	/** The pointer moved with a control held; `fine` for small steps. */
	drag(screen: Point, fine: boolean): void;
	/** The control is let go. */
	up(): void;
	/** The wheel over a pot of a running circuit turns it. True when it did. */
	wheel(screen: Point, deltaY: number, fine: boolean): boolean;
}

export function createLookTool(source: LookSource): LookTool {
	let last: string | null = null;
	let gesture: Gesture = { mode: 'idle' };
	const controlAt = (screen: Point): Instance | null => {
		if (!source.operating()) return null;
		const id = partOf(source.pick(screen)?.pick ?? null);
		return (id && source.part(id)) || null;
	};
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
		},
		down(screen) {
			const part = controlAt(screen);
			if (!part) return false;
			if (part.kind === 'pushbutton') {
				source.select([part.id]);
				source.press(part.id);
				gesture = { mode: 'press' };
				return true;
			}
			const knob = knobOf(part);
			if (!knob) return false;
			source.select([part.id]);
			gesture = {
				mode: 'turn',
				part: part.id,
				key: knob.key,
				from: Number(part.params[knob.key]),
				y: screen.y,
				min: knob.min ?? 0,
				max: knob.max ?? 1,
				first: true
			};
			return true;
		},
		drag(screen, fine) {
			if (gesture.mode !== 'turn') return;
			const value = dragTo(gesture.from, screen.y - gesture.y, rangeOf(gesture.min, gesture.max), fine);
			// Only a change is a step: the first one is the one undo goes back to.
			if (source.part(gesture.part)?.params[gesture.key] === value) return;
			if (source.turn(gesture.part, gesture.key, value, gesture.first) === null) gesture.first = false;
		},
		up() {
			if (gesture.mode === 'press') source.release();
			gesture = { mode: 'idle' };
		},
		wheel(screen, deltaY, fine) {
			// A held control keeps the wheel too: the camera is not moved under it.
			if (gesture.mode !== 'idle') return true;
			const part = controlAt(screen);
			const knob = part && knobOf(part);
			if (!part || !knob) return false;
			const value = wheelTo(Number(part.params[knob.key]), deltaY, rangeOf(knob.min, knob.max), fine);
			source.turn(part.id, knob.key, value, true);
			return true;
		}
	};
}
