/**
 * Where a hand is on the 3D board: which plane a pointer is read on while it
 * holds something, and the table point a ray gives on it.
 *
 * The tools work on table points, and a ray gives a point on a plane, so
 * every event needs one. Two kinds of gesture need two kinds of plane:
 *
 * - A thing that moves with the pointer (a part, a jumper's wire, a bend)
 *   is read on the level plane through the point that was grabbed. What a
 *   move is, is the difference between two points of that one plane, so the
 *   point grabbed stays under the pointer, at any height and from any angle,
 *   and a press that does not move gives no move.
 * - An end that is put somewhere (a leg bent, a jumper run or moved, a part
 *   placed) needs a place, not a difference: the top of the board or the
 *   header the ray lands on, else the table.
 *
 * The height of the first plane is read off what was picked, from the models
 * that drew it, and no height is written here.
 */

import type { Vec2 } from '../../canvas/geometry';
import type { Schematic } from '../../schematic/model';
import { footprintOf } from '../footprints';
import { planeHit, type Ray } from './camera';
import { landing, type Picked, type PickInput } from './pick';

/** The height of the plane a press holds, or null for a press that wants a place. */
export function heldHeight(picked: Picked | null, ray: Ray, schematic: Schematic): number | null {
	const pick = picked?.pick;
	if (!pick || picked.distance === null) return null;
	const y = ray.origin[1] + ray.direction[1] * picked.distance;
	switch (pick.kind) {
		case 'part':
		case 'jumper':
		case 'bend':
			return y;
		case 'leg': {
			// A part that bends puts a leg somewhere; a rigid one is carried by it.
			const kind = schematic.instances.find((i) => i.id === pick.part)?.kind;
			return kind && footprintOf(kind)?.shape.kind === 'rigid' ? y : null;
		}
		default:
			return null;
	}
}

/** A point of the table from a point of a plane. */
const onTable = (at: readonly [number, number, number]): Vec2 => ({ x: at[0], y: at[2] });

/**
 * The table point a ray gives: on the plane at `height` when a gesture holds
 * one, else where it lands (the top of a board or of a run of sockets, or
 * the table), and with no board the table. Null for a ray that runs away from
 * what it is read on. `distance` is how far along the ray that is.
 */
export function readAt(
	ray: Ray,
	height: number | null,
	input: Omit<PickInput, 'scene'> | null
): { point: Vec2; height: number; distance: number } | null {
	if (height !== null) {
		const at = planeHit(ray, height);
		return at && { point: onTable(at), height, distance: Math.hypot(at[0] - ray.origin[0], at[1] - ray.origin[1], at[2] - ray.origin[2]) };
	}
	const landed = input && landing(ray, input);
	if (landed) return { point: landed.point, height: landed.height, distance: landed.distance };
	const at = planeHit(ray, 0);
	return at && { point: onTable(at), height: 0, distance: Math.hypot(at[0] - ray.origin[0], at[1] - ray.origin[1], at[2] - ray.origin[2]) };
}
