/**
 * The paths wires take: a jumper's arch, a lead's fall to the table, a leg's
 * bend. Each is given as the points of a tube, close together where it turns
 * and far apart where it is straight, so a round bend costs few faces.
 */

import type { Vec3 } from './space';

/** A place a wire goes through, and which way it is going there. */
export interface Station {
	at: Vec3;
	way: Vec3;
}

const add = (a: Vec3, b: Vec3, f = 1): Vec3 => [a[0] + b[0] * f, a[1] + b[1] * f, a[2] + b[2] * f];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const size = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** A direction one unit long; along x for one with none. */
export function unit(a: Vec3): Vec3 {
	const length = size(a);
	return length > 1e-9 ? [a[0] / length, a[1] / length, a[2] / length] : [1, 0, 0];
}

/** The handle that makes a quarter turn between two square ways a quarter of an ellipse. */
const ROUND = 0.5523;

/** How many places a stretch between two stations is looked at. */
const FINE = 32;

/** The most a wire turns between two of its points, and the furthest it is off the curve between them: more, and its corners show. */
const TURN = (12 * Math.PI) / 180;
const OFF = 0.8;

/** The smooth way from one station to the next, as `FINE` points after the first. */
function stretch(from: Station, to: Station): Vec3[] {
	const chord = sub(to.at, from.at);
	const span = size(chord);
	if (span < 1e-9) return [to.at];
	// As far along each way as the chord goes that way. One that starts off the wrong way swings round.
	const reach = (way: Vec3) => {
		const along = dot(chord, way);
		return ROUND * (along > 0 ? Math.max(along, 0.15 * span) : 0.7 * span);
	};
	const b = add(from.at, from.way, reach(from.way));
	const c = add(to.at, to.way, -reach(to.way));
	return Array.from({ length: FINE }, (_, i): Vec3 => {
		const t = (i + 1) / FINE;
		if (t === 1) return to.at;
		const u = 1 - t;
		const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
		return [0, 1, 2].map((k) => p * from.at[k] + q * b[k] + r * c[k] + s * to.at[k]) as unknown as Vec3;
	});
}

/** The points of a path that its shape needs: those marked to be kept, and one wherever it has turned enough. */
export function thin(points: readonly Vec3[], keep: ReadonlySet<number> = new Set()): Vec3[] {
	const out: Vec3[] = [points[0]];
	let turned = 0;
	let gone = 0;
	let way = unit(sub(points[1], points[0]));
	for (let i = 1; i < points.length - 1; i++) {
		const step = sub(points[i + 1], points[i]);
		const next = unit(step);
		gone += size(sub(points[i], points[i - 1]));
		turned += Math.acos(Math.min(Math.max(dot(way, next), -1), 1));
		way = next;
		// How far a chord is off an arc: an eighth of its length by its turn.
		if (turned < TURN && (gone * turned) / 8 < OFF && !keep.has(i)) continue;
		out.push(points[i]);
		turned = 0;
		gone = 0;
	}
	out.push(points[points.length - 1]);
	return out;
}

/**
 * A smooth wire through stations, each passed exactly. `shape` moves a point
 * between two of them, for a sag, or to keep it off what is under it.
 */
export function throughStations(stations: readonly Station[], shape?: (point: Vec3, stretch: number, t: number) => Vec3): Vec3[] {
	const points: Vec3[] = [stations[0].at];
	const keep = new Set<number>();
	for (let i = 1; i < stations.length; i++) {
		stretch(stations[i - 1], stations[i]).forEach((point, k, all) => {
			const last = k === all.length - 1;
			points.push(last || !shape ? point : shape(point, i - 1, (k + 1) / all.length));
		});
		keep.add(points.length - 1);
	}
	return thin(points, keep);
}

/**
 * A smooth line from the first of some points to the last, pulled towards
 * those between, which it does not go through: a wire that is led round
 * places and not nailed to them, so none of them makes a corner in it. A
 * cubic B-spline, held at its ends. Also where on it each of the points
 * between pulls, as a place in its points.
 */
export function pulledLine(points: readonly Vec3[], steps: number): { line: Vec3[]; pulls: number[] } {
	const last = points.length - 1;
	const degree = Math.min(3, last);
	const spans = last - degree + 1;
	const knot = (i: number) => Math.min(Math.max(i - degree, 0), spans);
	const at = (u: number): Vec3 => {
		const span = Math.min(Math.floor(u), spans - 1) + degree;
		// De Boor: between neighbours, then between those, until one is left.
		const d = Array.from({ length: degree + 1 }, (_, j) => points[j + span - degree]);
		for (let r = 1; r <= degree; r++) {
			for (let j = degree; j >= r; j--) {
				const low = knot(j + span - degree);
				const f = (u - low) / (knot(j + 1 + span - r) - low);
				d[j] = [0, 1, 2].map((k) => d[j - 1][k] + (d[j][k] - d[j - 1][k]) * f) as unknown as Vec3;
			}
		}
		return d[degree];
	};
	const line = Array.from({ length: steps + 1 }, (_, i) => at((spans * i) / steps));
	const pulls = points.slice(1, -1).map((_, i) => {
		let sum = 0;
		for (let j = 1; j <= degree; j++) sum += knot(i + 1 + j);
		return Math.round(((sum / degree) * steps) / spans);
	});
	return { line, pulls };
}

/** Points round a right-angled bend, one end included. */
const BEND_STEPS = 4;

/** A path of straight lines with each corner rounded off, by a radius or as much of one as there is room for. */
export function rounded(points: readonly Vec3[], radius: number): Vec3[] {
	const out: Vec3[] = [points[0]];
	for (let i = 1; i < points.length - 1; i++) {
		const [before, corner, after] = [points[i - 1], points[i], points[i + 1]];
		const [back, on] = [sub(before, corner), sub(after, corner)];
		const angle = Math.PI - Math.acos(Math.min(Math.max(dot(unit(back), unit(on)), -1), 1));
		// Next to nothing to round, or no room to.
		if (angle < 0.05 || size(back) < 1e-6 || size(on) < 1e-6) {
			out.push(corner);
			continue;
		}
		const cut = Math.min(radius * Math.tan(angle / 2), size(back) * 0.45, size(on) * 0.45);
		const a = add(corner, unit(back), cut);
		const b = add(corner, unit(on), cut);
		const steps = Math.max(2, Math.ceil((BEND_STEPS * angle) / (Math.PI / 2)));
		for (let k = 0; k <= steps; k++) {
			const t = k / steps;
			const u = 1 - t;
			out.push([0, 1, 2].map((n) => u * u * a[n] + 2 * u * t * corner[n] + t * t * b[n]) as unknown as Vec3);
		}
	}
	out.push(points[points.length - 1]);
	return out;
}
