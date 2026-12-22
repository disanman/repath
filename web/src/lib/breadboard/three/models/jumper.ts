/**
 * A jumper, or a battery's lead, as a wire that leaves each end straight up
 * and arches between them, with a sleeve and a pin at each end that plugs in.
 *
 * A jumper's path in the document is two ends and optional bends, points on
 * the table "for drawing only". Here the wire is one arch however many bends
 * it has: each pulls it aside, as on the flat board, but leaves no corner in
 * it, as a real wire has none.
 */

import type { Point } from '../../../schematic/model';
import { BOARD_COLOURS, JUMPER_INK } from '../../colours';
import type { Jumper } from '../../lower';
import { pulledLine, thin, throughStations, unit, type Station } from '../curve';
import { INKS } from '../inks';
import { wire, type Piece } from '../pieces';
import { MM, type Vec3 } from '../space';

/** How far a wire leaves its hole straight up: the length of its sleeve. */
export const SLEEVE = 6 * MM;

/** A jumper's wire, 1.4 mm thick. */
export const JUMPER_RADIUS = 0.7 * MM;

/** How much of the pin shows between the hole and the sleeve. */
const PIN_SHOWN = 1 * MM;
const PIN_RADIUS = 0.32 * MM;

/** A sleeve is moulded: 2.4 mm thick at the pin, a little narrower at the lip the wire comes out of. Heights from the pin. */
const SLEEVE_PROFILE = [
	{ x: 0, y: 0 },
	{ x: 1.2 * MM, y: 0 },
	{ x: 0.98 * MM, y: 4.75 * MM },
	{ x: 0.6 * MM, y: SLEEVE - PIN_SHOWN }
];
const SLEEVE_SIDES = 20;

const TUBE_SIDES = 8;

/** Each jumper is lifted a little more than the one before, in a cycle, so two that cross do not flicker through each other. */
const LIFT_STEP = 0.4 * MM;
const LIFT_CYCLE = 8;

/** How far the arch's top is above the higher end, for a span: a short jumper sits low, a long one arches. */
export function apexRise(span: number): number {
	return Math.min(Math.max(0.3 * span, 9 * MM), 30 * MM);
}

/** How much higher the jumper at a place in the list is drawn. */
export function jumperLift(index: number): number {
	return (index % LIFT_CYCLE) * LIFT_STEP;
}

const DOWN: Vec3 = [0, -1, 0];

/**
 * A wire held upright at both ends is a cubic between them, its handles
 * straight up. For a part `t` of it: how far along it is over the table, and
 * how high, both 0 to 1. It leans over as soon as it is free, with no corner
 * over its sleeve.
 */
const alongAt = (t: number) => t * t * (3 - 2 * t);
const highAt = (t: number) => 4 * t * (1 - t);
/** Which part of it is so far along: the way back. */
const partAt = (s: number) => 0.5 - Math.sin(Math.asin(Math.min(Math.max(1 - 2 * s, -1), 1)) / 3);

/** Points along an arch, before those its shape does not need are left out. */
const ARCH_STEPS = 96;
const PLAN_STEPS = 128;

/** A wire seen from above, how far along it each of its points is, and which of them each bend pulls. */
function plan(from: Vec3, to: Vec3, bends: readonly Point[]): { points: Vec3[]; along: number[]; pulls: number[] } {
	const { line, pulls } = pulledLine([[from[0], 0, from[2]], ...bends.map((bend): Vec3 => [bend.x, 0, bend.y]), [to[0], 0, to[2]]], PLAN_STEPS);
	const along = [0];
	for (let i = 1; i < line.length; i++) along.push(along[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][2] - line[i - 1][2]));
	return { points: line, along, pulls };
}

/** The height of a wire between two ends, at a part `t` of it. */
function heightAt(from: Vec3, to: Vec3, lift: number, t: number): number {
	const top = Math.max(from[1], to[1]) + apexRise(Math.hypot(to[0] - from[0], to[2] - from[2])) + lift;
	const foot = (t < 0.5 ? from[1] : to[1]) + SLEEVE;
	return foot + (top - foot) * highAt(t);
}

/** Where on a wire each of its bends pulls it: what a pointer takes hold of. */
export function bendPlaces(from: Vec3, to: Vec3, bends: readonly Point[], lift = 0): Vec3[] {
	const { points, along, pulls } = plan(from, to, bends);
	const total = along[along.length - 1] || 1;
	return pulls.map((i) => [points[i][0], heightAt(from, to, lift, partAt(along[i] / total)), points[i][2]]);
}

/**
 * The points of a wire from one end to another, led round its bends, each
 * end at its own height. It starts and ends on the ends, goes straight up out
 * of each through a point over it, and is one arch between those: highest
 * half way along, whatever the bends.
 */
export function wirePath(from: Vec3, to: Vec3, bends: readonly Point[] = [], lift = 0): Vec3[] {
	const { points: line, along } = plan(from, to, bends);
	const total = along[along.length - 1];
	let k = 1;
	const points = Array.from({ length: ARCH_STEPS + 1 }, (_, i): Vec3 => {
		const t = i / ARCH_STEPS;
		const far = alongAt(t) * total;
		while (k < along.length - 1 && along[k] < far) k++;
		const step = along[k] - along[k - 1];
		const f = step > 0 ? Math.min((far - along[k - 1]) / step, 1) : 0;
		const [a, b] = [line[k - 1], line[k]];
		return [a[0] + (b[0] - a[0]) * f, heightAt(from, to, lift, t), a[2] + (b[2] - a[2]) * f];
	});
	// The top of the arch is a point of it, however straight it is there.
	return [from, ...thin(points, new Set([ARCH_STEPS / 2])), to];
}

/** How close to the snap and to what it climbs a long lead leaves the table. */
const LIE = 18 * MM;

/**
 * A lead from a battery's snap to its end. It leaves the snap along `out`
 * and comes down into its hole from above, over the edge of what that is on.
 * One with far to go lies on the table on the way. `ground` is how high the
 * surface is under a table point: the lead never goes through it. `round` is
 * a place it goes by first, to be clear of the battery it comes from.
 */
export function leadPath(from: Vec3, out: Vec3, to: Vec3, ground: (x: number, z: number) => number, round?: Vec3): Vec3[] {
	const start: Vec3 = [from[0] + out[0], from[1] + out[1], from[2] + out[2]];
	const begin = round ?? start;
	const way = unit([to[0] - begin[0], 0, to[2] - begin[2]]);
	const span = Math.hypot(to[0] - begin[0], to[2] - begin[2]);
	// Where the straight way there first meets something to climb, or short of the end with nothing to.
	const STEPS = 96;
	let climb = span * 0.75;
	for (let i = 1; i < STEPS; i++) {
		const d = (span * i) / STEPS;
		if (ground(begin[0] + way[0] * d, begin[2] + way[2] * d) <= 0) continue;
		climb = (span * (i - 1)) / STEPS;
		break;
	}
	const at = (d: number, height: number): Vec3 => [begin[0] + way[0] * d, height, begin[2] + way[2] * d];
	const stations: Station[] = [{ at: start, way: unit(out) }];
	if (round) stations.push({ at: round, way: unit([to[0] - start[0], 0, to[2] - start[2]]) });
	if (climb > 2.5 * LIE) {
		stations.push({ at: at(LIE, JUMPER_RADIUS), way });
		stations.push({ at: at(climb - LIE, JUMPER_RADIUS), way });
	}
	// With the climb right at its start it goes up on its way over: a place above another makes a kink.
	const over = Math.max(climb, 0.45 * span);
	stations.push({ at: at(over, to[1] + Math.max(apexRise(span - over), SLEEVE + 2 * MM)), way });
	stations.push({ at: [to[0], to[1] + SLEEVE, to[2]], way: DOWN });
	const path = throughStations(stations, (p) => [p[0], Math.max(p[1], ground(p[0], p[2]) + JUMPER_RADIUS), p[2]]);
	return [from, ...path, to];
}

/** The end of a wire that plugs in: a metal pin into the hole, and a sleeve over where the wire meets it. */
export function plugPieces(end: Vec3): Piece[] {
	const neck: Vec3 = [end[0], end[1] + PIN_SHOWN, end[2]];
	return [
		wire(end, neck, PIN_RADIUS, 'metal', INKS.gold),
		{
			shape: 'lathe',
			geometry: { profile: SLEEVE_PROFILE, sides: SLEEVE_SIDES },
			at: { position: neck },
			material: 'plastic',
			colour: BOARD_COLOURS.sleeve
		}
	];
}

/**
 * Which end of a jumper a piece of `jumperPieces` belongs to: the wire first,
 * then the pieces of each end's plug, in the order `jumperPieces` lays them.
 * Null for the wire itself.
 */
export function plugEnd(index: number): 'from' | 'to' | null {
	const per = plugPieces([0, 0, 0]).length;
	if (index < 1) return null;
	return index <= per ? 'from' : 'to';
}

/** A wire along a path whose ends plug in or not: one that does starts inside its sleeve, where its pin leaves off. */
export function wireTube(path: readonly Vec3[], colour: string, plugged: { from: boolean; to: boolean }): Piece {
	const inside = (end: Vec3): Vec3 => [end[0], end[1] + SLEEVE - 1 * MM, end[2]];
	const points = [...path];
	const last = points.length - 1;
	if (plugged.from) points[0] = inside(points[0]);
	if (plugged.to) points[last] = inside(points[last]);
	return {
		shape: 'tube',
		geometry: { path: points, radius: JUMPER_RADIUS, sides: TUBE_SIDES },
		at: { position: [0, 0, 0] },
		material: 'plastic',
		colour
	};
}

/** A jumper between two scene points, at its place in the list: its wire first, then each end's pin and sleeve. */
export function jumperPieces(jumper: Jumper, from: Vec3, to: Vec3, index: number): Piece[] {
	const colour = JUMPER_INK[jumper.colour];
	return [
		wireTube(wirePath(from, to, jumper.bends, jumperLift(index)), colour, { from: true, to: true }),
		...plugPieces(from),
		...plugPieces(to)
	];
}
