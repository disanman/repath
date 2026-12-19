/**
 * A jumper, or a battery's lead, as a wire that leaves each end straight up
 * and arches between them.
 *
 * A jumper's path in the document is two ends and optional bends, points on
 * the table "for drawing only". Here each bend is a point the arch goes
 * through, so a bend still pulls the wire aside, as it does on the flat board.
 */

import { CatmullRomCurve3, Vector3 } from 'three';
import type { Point } from '../../../schematic/model';
import { JUMPER_INK } from '../../colours';
import type { Jumper } from '../../lower';
import type { Piece } from '../pieces';
import { MM, type Vec3 } from '../space';

/** How far a wire leaves its hole straight up: the length of its sleeve. */
export const SLEEVE = 6 * MM;

/** A jumper's wire, 1.4 mm thick. */
export const JUMPER_RADIUS = 0.7 * MM;

/** Sides of a jumper's tube, and the least pieces along it. */
const TUBE_SIDES = 6;
const TUBE_PIECES = 24;

/** Each jumper is lifted a little more than the one before, in a cycle, so two that cross do not flicker through each other. */
const LIFT_STEP = 0.4 * MM;
const LIFT_CYCLE = 8;

/** How far the arch's top is above the higher end, for a span: a short jumper sits low, a long one arches. */
export function apexRise(span: number): number {
	return Math.min(Math.max(0.3 * span, 8 * MM), 30 * MM);
}

/** How much higher the jumper at a place in the list is drawn. */
export function jumperLift(index: number): number {
	return (index % LIFT_CYCLE) * LIFT_STEP;
}

/**
 * The points of a wire from one end to another through its bends, each end
 * at its own height. It starts and ends on the ends, passes through a point
 * straight above each, then over every bend at the height of the top of the
 * arch, or over the middle with no bend.
 */
export function wirePath(from: Vec3, to: Vec3, bends: readonly Point[] = [], lift = 0): Vec3[] {
	const span = Math.hypot(to[0] - from[0], to[2] - from[2]);
	const apex = Math.max(from[1], to[1]) + apexRise(span) + lift;
	const over: Vec3[] =
		bends.length > 0
			? bends.map((bend) => [bend.x, apex, bend.y])
			: [[(from[0] + to[0]) / 2, apex, (from[2] + to[2]) / 2]];
	const control: Vec3[] = [from, [from[0], from[1] + SLEEVE, from[2]], ...over, [to[0], to[1] + SLEEVE, to[2]], to];
	// Centripetal, so the curve does not swing wide of a tight corner or dip under an end.
	const curve = new CatmullRomCurve3(
		control.map((p) => new Vector3(p[0], p[1], p[2])),
		false,
		'centripetal'
	);
	// The same number of pieces in every span, so each control point is a point of the path.
	const spans = control.length - 1;
	const each = Math.ceil(TUBE_PIECES / spans);
	const floor = Math.min(from[1], to[1]);
	const path: Vec3[] = [];
	for (let i = 0; i <= spans * each; i++) {
		const p = curve.getPoint(i / (spans * each));
		path.push([p.x, Math.max(p.y, floor), p.z]);
	}
	path[0] = from;
	path[path.length - 1] = to;
	return path;
}

/** A jumper between two scene points, at its place in the list. */
export function jumperPieces(jumper: Jumper, from: Vec3, to: Vec3, index: number): Piece[] {
	return [
		{
			shape: 'tube',
			geometry: { path: wirePath(from, to, jumper.bends, jumperLift(index)), radius: JUMPER_RADIUS, sides: TUBE_SIDES },
			at: { position: [0, 0, 0] },
			material: 'plastic',
			colour: JUMPER_INK[jumper.colour]
		}
	];
}
