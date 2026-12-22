/**
 * Two fingers on the 3D view: what a pair of moves asks of the camera.
 *
 * A map application's gestures, since one finger has to build here: pinching
 * zooms about the middle of the fingers, turning them turns the view about
 * the point under that middle, and moving them together pans: sideways at
 * any time, up and down as a tilt when the first move was a tilt. Which of
 * the two it is, is decided once, on the first 12 px, and holds until the
 * fingers lift. Pure: the rig is moved by the caller, and a test reads the
 * steps without one.
 */

import type { Vec2 } from '../../canvas/geometry';
import type { Pair } from '../../canvas/pointers';

/**
 * Pixels the middle of the fingers goes, or the distance between them changes,
 * or the line between them turns (as the arc its end makes), before the
 * gesture is decided. The two fingers are heard one event each, so what is
 * measured is what they do together, not what either did.
 */
export const DECIDE = 12;
/** The least that the fingers' directions agree on, as a cosine, for them to be moving together. */
const TOGETHER = 0.75;
/** The least a finger has gone to have been heard moving. */
const HEARD = 1;
/** How far one finger goes alone before the other is taken to be staying. */
const APART = 2 * DECIDE;
/** How much the distance between the fingers may change, as a part of it, in a tilt. */
const STEADY = 0.2;

export type TouchMode = 'pinch' | 'tilt';

export interface TouchGesture {
	/** Where the fingers landed: what the decision is measured from. */
	readonly start: Pair;
	/** Where they were at the last step. */
	readonly last: Pair;
	/** Null until the fingers have gone far enough to tell. */
	readonly mode: TouchMode | null;
}

/** What one step asks of the camera. */
export interface TouchStep {
	/** Move the view so what was under `from` is under `to`. */
	pan: { from: Vec2; to: Vec2 } | null;
	/** The factor the distance between the fingers has changed by, above one for apart. */
	spread: number;
	/** How far the line between the fingers has turned, in radians, clockwise on the screen. */
	turn: number;
	/** How far the middle has gone down the screen, in pixels, for a tilt. */
	tilt: number;
	/** Where the middle of the fingers is now: what a turn is about. */
	about: Vec2;
}

export function middle(pair: Pair): Vec2 {
	return { x: (pair[0].x + pair[1].x) / 2, y: (pair[0].y + pair[1].y) / 2 };
}

export function spreadOf(pair: Pair): number {
	return Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y);
}

function angleOf(pair: Pair): number {
	return Math.atan2(pair[1].y - pair[0].y, pair[1].x - pair[0].x);
}

/** The gesture two fingers have just begun. */
export function beginTouch(fingers: Pair): TouchGesture {
	return { start: fingers, last: fingers, mode: null };
}

/**
 * Tilt, or pinch: the fingers moving the same way, more up or down than
 * sideways, with the distance between them changing by less than a fifth.
 */
export function decide(start: Pair, now: Pair): TouchMode {
	const a = { x: now[0].x - start[0].x, y: now[0].y - start[0].y };
	const b = { x: now[1].x - start[1].x, y: now[1].y - start[1].y };
	const la = Math.hypot(a.x, a.y);
	const lb = Math.hypot(b.x, b.y);
	// A finger that has not moved is a centre to turn about, and no part of a tilt.
	if (la === 0 || lb === 0) return 'pinch';
	if ((a.x * b.x + a.y * b.y) / (la * lb) < TOGETHER) return 'pinch';
	if (Math.abs(a.y + b.y) <= Math.abs(a.x + b.x)) return 'pinch';
	const was = spreadOf(start);
	if (Math.abs(spreadOf(now) - was) >= was * STEADY) return 'pinch';
	return 'tilt';
}

/**
 * The fingers are at `now`. Returns the gesture to keep and what it asks:
 * nothing until it is decided, then everything the fingers have done since
 * they landed, and after that each move on its own.
 */
export function stepTouch(gesture: TouchGesture, now: Pair): { gesture: TouchGesture; step: TouchStep | null } {
	let mode = gesture.mode;
	let from = gesture.last;
	if (!mode) {
		const far = Math.max(travelled(gesture.start, now), Math.abs(spreadOf(now) - spreadOf(gesture.start)), arc(gesture.start, now));
		if (far < DECIDE) return { gesture: { ...gesture, last: now }, step: null };
		// One finger heard before the other has moved a pair by itself. Wait for the other, unless it is not coming: a finger that stays is a pinch about it.
		const [a, b] = [moved(gesture.start[0], now[0]), moved(gesture.start[1], now[1])];
		if (Math.min(a, b) < HEARD && Math.max(a, b) < APART) return { gesture: { ...gesture, last: now }, step: null };
		mode = decide(gesture.start, now);
		from = gesture.start;
	}
	const centre = middle(now);
	const was = middle(from);
	const step: TouchStep = {
		// A tilt keeps to sideways: what is up and down of it is the tilt.
		pan: { from: was, to: mode === 'tilt' ? { x: centre.x, y: was.y } : centre },
		spread: mode === 'tilt' || spreadOf(from) < 1 ? 1 : spreadOf(now) / spreadOf(from),
		turn: mode === 'tilt' ? 0 : wrap(angleOf(now) - angleOf(from)),
		tilt: mode === 'tilt' ? centre.y - was.y : 0,
		about: centre
	};
	return { gesture: { start: gesture.start, last: now, mode }, step };
}

function moved(from: Vec2, to: Vec2): number {
	return Math.hypot(to.x - from.x, to.y - from.y);
}

/** How far the middle of the fingers has gone. */
function travelled(start: Pair, now: Pair): number {
	const [a, b] = [middle(start), middle(now)];
	return Math.hypot(b.x - a.x, b.y - a.y);
}

/** How far the end of the line between the fingers has gone round, by turning alone. */
function arc(start: Pair, now: Pair): number {
	return (Math.abs(wrap(angleOf(now) - angleOf(start))) * spreadOf(start)) / 2;
}

/** An angle in (-π, π]: two fingers cannot turn half a turn between two moves. */
function wrap(angle: number): number {
	let turned = angle;
	while (turned > Math.PI) turned -= 2 * Math.PI;
	while (turned <= -Math.PI) turned += 2 * Math.PI;
	return turned;
}
