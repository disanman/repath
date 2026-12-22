/**
 * A piece's shape as vertices and faces, in its own frame, before it is put
 * in its place: plain arrays, so a shape is checked with no GPU.
 *
 * Every solid has the normals it is shaded with. That is what makes a few
 * faces look round: a bevel's corners keep the normals of the flat faces they
 * join, so the light rolls over the edge.
 */

import { ShapeUtils, Vector2 } from 'three';
import type { Vec2 } from '../../canvas/geometry';
import { sphereDetail, type Piece } from './pieces';
import type { Vec3 } from './space';

export interface Solid {
	/** Three numbers a vertex. */
	position: number[];
	normal: number[];
	/** Two a vertex, each 0 to 1 from the top left of a textured face; null for a shape with no such face. */
	uv: number[] | null;
	/** Three vertices a triangle, counter-clockwise from outside. */
	index: number[];
}

const empty = (): Solid => ({ position: [], normal: [], uv: null, index: [] });

function vertex(solid: Solid, x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
	solid.position.push(x, y, z);
	solid.normal.push(nx, ny, nz);
	return solid.position.length / 3 - 1;
}

/** A triangle, turned to face the way its vertices' normals do. */
function face(solid: Solid, a: number, b: number, c: number): void {
	const p = solid.position;
	const n = solid.normal;
	const [ux, uy, uz] = [p[3 * b] - p[3 * a], p[3 * b + 1] - p[3 * a + 1], p[3 * b + 2] - p[3 * a + 2]];
	const [vx, vy, vz] = [p[3 * c] - p[3 * a], p[3 * c + 1] - p[3 * a + 1], p[3 * c + 2] - p[3 * a + 2]];
	const out =
		(uy * vz - uz * vy) * (n[3 * a] + n[3 * b] + n[3 * c]) +
		(uz * vx - ux * vz) * (n[3 * a + 1] + n[3 * b + 1] + n[3 * c + 1]) +
		(ux * vy - uy * vx) * (n[3 * a + 2] + n[3 * b + 2] + n[3 * c + 2]);
	if (out < 0) solid.index.push(a, c, b);
	else solid.index.push(a, b, c);
}

function quad(solid: Solid, a: number, b: number, c: number, d: number): void {
	face(solid, a, b, c);
	face(solid, a, c, d);
}

/** A box about its centre. With a bevel, each edge and corner is cut that far in and shaded round. */
export function boxSolid(size: Vec3, bevel = 0): Solid {
	const solid = empty();
	const half = [size[0] / 2, size[1] / 2, size[2] / 2];
	const cut = Math.min(bevel, half[0] * 0.95, half[1] * 0.95, half[2] * 0.95);
	// Each corner has a vertex on each of the three faces that meet there.
	const corner = (signs: readonly number[]) => (signs[0] > 0 ? 1 : 0) + (signs[1] > 0 ? 2 : 0) + (signs[2] > 0 ? 4 : 0);
	const at = (signs: readonly number[], axis: number) => 3 * corner(signs) + axis;
	for (let c = 0; c < 8; c++) {
		const signs = [c & 1 ? 1 : -1, c & 2 ? 1 : -1, c & 4 ? 1 : -1];
		for (let axis = 0; axis < 3; axis++) {
			const p = signs.map((sign, i) => sign * (half[i] - (i === axis ? 0 : cut)));
			const n = [0, 0, 0];
			n[axis] = signs[axis];
			vertex(solid, p[0], p[1], p[2], n[0], n[1], n[2]);
		}
	}
	const signed = (axis: number, a: number, b: number, sa: number, sb: number, s: number) => {
		const signs = [0, 0, 0];
		signs[axis] = s;
		signs[a] = sa;
		signs[b] = sb;
		return signs;
	};
	for (let axis = 0; axis < 3; axis++) {
		const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
		for (const s of [-1, 1]) {
			const v = (sa: number, sb: number) => at(signed(axis, a, b, sa, sb, s), axis);
			quad(solid, v(-1, -1), v(1, -1), v(1, 1), v(-1, 1));
		}
		if (cut <= 0) continue;
		// The four edges along this axis: each between the faces of the other two.
		for (const sa of [-1, 1]) {
			for (const sb of [-1, 1]) {
				const [low, high] = [signed(axis, a, b, sa, sb, -1), signed(axis, a, b, sa, sb, 1)];
				quad(solid, at(low, a), at(high, a), at(high, b), at(low, b));
			}
		}
	}
	if (cut > 0) for (let c = 0; c < 8; c++) face(solid, 3 * c, 3 * c + 1, 3 * c + 2);
	return solid;
}

/** The sharpest turn in a profile or an outline that is shaded as a curve, as the cosine of it: about 41°. */
const SMOOTH = 0.75;

/** A profile turned about the up axis. */
export function latheSolid(profile: readonly Vec2[], sides: number, faceted = false): Solid {
	const solid = empty();
	const count = profile.length - 1;
	// Which way each part of the profile faces, seen as a cut through the solid.
	const out = Array.from({ length: count }, (_, i) => {
		const dx = profile[i + 1].x - profile[i].x;
		const dy = profile[i + 1].y - profile[i].y;
		const length = Math.hypot(dx, dy) || 1;
		return { x: dy / length, y: -dx / length };
	});
	const between = (a: Vec2, b: Vec2): Vec2 | null => {
		if (a.x * b.x + a.y * b.y < SMOOTH) return null;
		const length = Math.hypot(a.x + b.x, a.y + b.y);
		return { x: (a.x + b.x) / length, y: (a.y + b.y) / length };
	};
	const ring = (p: Vec2, n: Vec2, turn: number) =>
		Array.from({ length: sides }, (_, k) => {
			const angle = ((k + turn) / sides) * 2 * Math.PI;
			const facing = ((k + 0.5) / sides) * 2 * Math.PI;
			const way = faceted ? facing : angle;
			return vertex(solid, p.x * Math.cos(angle), p.y, p.x * Math.sin(angle), n.x * Math.cos(way), n.y, n.x * Math.sin(way));
		});
	let shared: number[] | null = null;
	for (let i = 0; i < count; i++) {
		const next = i + 1 < count ? between(out[i], out[i + 1]) : null;
		// A side of its own has two corners at each end; a round one shares them with its neighbours.
		const lower = [shared ?? ring(profile[i], out[i], 0)];
		const upper = [ring(profile[i + 1], next ?? out[i], 0)];
		if (faceted) {
			lower.push(ring(profile[i], out[i], 1));
			upper.push(ring(profile[i + 1], next ?? out[i], 1));
		}
		for (let k = 0; k < sides; k++) {
			const [a, d] = [lower[0][k], upper[0][k]];
			const [b, c] = faceted ? [lower[1][k], upper[1][k]] : [lower[0][(k + 1) % sides], upper[0][(k + 1) % sides]];
			// At the axis a side comes to a point.
			if (profile[i].x > 0) face(solid, a, b, d);
			if (profile[i + 1].x > 0) face(solid, b, c, d);
		}
		shared = next && !faceted ? upper[0] : null;
	}
	return solid;
}

/** The profile of a ball, or of its upper half standing on its flat, with no face there. */
function ballProfile(rings: number, dome: boolean): Vec2[] {
	const reach = dome ? Math.PI / 2 : Math.PI;
	return Array.from({ length: rings + 1 }, (_, i) => {
		const angle = reach * (1 - i / rings);
		// The poles are on the axis, not next to it.
		return { x: angle < 1e-9 || Math.PI - angle < 1e-9 ? 0 : Math.sin(angle), y: Math.cos(angle) };
	});
}

function sphereSolid(geometry: Extract<Piece, { shape: 'sphere' }>['geometry']): Solid {
	const { sides, rings } = sphereDetail(geometry);
	const solid = latheSolid(ballProfile(rings, geometry.dome ?? false), sides);
	const squash = geometry.squash ?? [1, 1, 1];
	for (let i = 0; i < solid.position.length; i += 3) {
		// On a ball a point is its own normal, so a dome meets what is under it with no edge.
		const n = [0, 1, 2].map((axis) => solid.position[i + axis] / squash[axis]);
		const length = Math.hypot(n[0], n[1], n[2]) || 1;
		for (let axis = 0; axis < 3; axis++) {
			solid.position[i + axis] *= squash[axis] * geometry.radius;
			solid.normal[i + axis] = n[axis] / length;
		}
	}
	return solid;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => {
	const length = Math.hypot(a[0], a[1], a[2]);
	return length > 1e-12 ? [a[0] / length, a[1] / length, a[2] / length] : [0, 1, 0];
};

/** A round wire along a path: a ring at each point, carried along with no twist. */
export function tubeSolid(path: readonly Vec3[], radius: number, sides: number, capped = false): Solid {
	const solid = empty();
	const last = path.length - 1;
	const steps = path.slice(1).map((p, i) => unit(sub(p, path[i])));
	const ways = path.map((_, i): Vec3 => {
		if (i === 0) return steps[0];
		if (i === last) return steps[last - 1];
		const [a, b] = [steps[i - 1], steps[i]];
		return unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
	});
	let across = unit(cross(ways[0], Math.abs(ways[0][1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
	const rings: number[][] = [];
	path.forEach((p, i) => {
		const way = ways[i];
		// What was across the wire at the last ring, less what of it is now along.
		const lean = dot(across, way);
		across = unit([across[0] - way[0] * lean, across[1] - way[1] * lean, across[2] - way[2] * lean]);
		const other = cross(way, across);
		rings.push(
			Array.from({ length: sides }, (_, k) => {
				const angle = (k / sides) * 2 * Math.PI;
				const [c, s] = [Math.cos(angle), Math.sin(angle)];
				const n: Vec3 = [across[0] * c + other[0] * s, across[1] * c + other[1] * s, across[2] * c + other[2] * s];
				return vertex(solid, p[0] + n[0] * radius, p[1] + n[1] * radius, p[2] + n[2] * radius, n[0], n[1], n[2]);
			})
		);
	});
	for (let i = 0; i < last; i++) {
		for (let k = 0; k < sides; k++) {
			const next = (k + 1) % sides;
			quad(solid, rings[i][k], rings[i][next], rings[i + 1][next], rings[i + 1][k]);
		}
	}
	if (!capped) return solid;
	for (const [ring, way] of [
		[rings[0], [-ways[0][0], -ways[0][1], -ways[0][2]]],
		[rings[last], ways[last]]
	] as const) {
		const end = ring.map((v) => vertex(solid, ...(solid.position.slice(3 * v, 3 * v + 3) as [number, number, number]), way[0], way[1], way[2]));
		for (let k = 2; k < sides; k++) face(solid, end[0], end[k - 1], end[k]);
	}
	return solid;
}

/** The wall round an outline: outside it, or inside a hole through it. */
function wall(solid: Solid, outline: readonly Vec2[], depth: number, hole: boolean): void {
	// Which way round the outline goes says which side of an edge is outside.
	const area = outline.reduce((sum, p, i) => {
		const q = outline[(i + 1) % outline.length];
		return sum + p.x * q.y - q.x * p.y;
	}, 0);
	const turn = (area < 0 ? -1 : 1) * (hole ? -1 : 1);
	const count = outline.length;
	const out = outline.map((p, i) => {
		const q = outline[(i + 1) % count];
		const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
		return { x: (turn * (q.y - p.y)) / length, y: (-turn * (q.x - p.x)) / length };
	});
	const joined = (a: Vec2, b: Vec2): Vec2 => {
		if (a.x * b.x + a.y * b.y < SMOOTH) return b;
		const length = Math.hypot(a.x + b.x, a.y + b.y);
		return { x: (a.x + b.x) / length, y: (a.y + b.y) / length };
	};
	outline.forEach((p, i) => {
		const q = outline[(i + 1) % count];
		const from = joined(out[(i + count - 1) % count], out[i]);
		const to = joined(out[(i + 1) % count], out[i]);
		quad(
			solid,
			vertex(solid, p.x, 0, p.y, from.x, 0, from.y),
			vertex(solid, q.x, 0, q.y, to.x, 0, to.y),
			vertex(solid, q.x, depth, q.y, to.x, 0, to.y),
			vertex(solid, p.x, depth, p.y, from.x, 0, from.y)
		);
	});
}

/** An outline raised by a depth, with any holes through it, and apart from it its top, which can hold a texture. */
export function extrudeSolids(outline: readonly Vec2[], depth: number, holes: readonly Vec2[][] = []): { top: Solid; rest: Solid } {
	const top = empty();
	const rest = empty();
	const xs = outline.map((p) => p.x);
	const ys = outline.map((p) => p.y);
	const [x, y] = [Math.min(...xs), Math.min(...ys)];
	const [w, h] = [Math.max(...xs) - x || 1, Math.max(...ys) - y || 1];
	top.uv = [];
	const points = [...outline, ...holes.flat()];
	const upper = points.map((p) => {
		top.uv!.push((p.x - x) / w, (p.y - y) / h);
		return vertex(top, p.x, depth, p.y, 0, 1, 0);
	});
	const lower = points.map((p) => vertex(rest, p.x, 0, p.y, 0, -1, 0));
	const flat = (ring: readonly Vec2[]) => ring.map((p) => new Vector2(p.x, p.y));
	for (const [a, b, c] of ShapeUtils.triangulateShape(flat(outline), holes.map(flat))) {
		face(top, upper[a], upper[b], upper[c]);
		face(rest, lower[a], lower[b], lower[c]);
	}
	wall(rest, outline, depth, false);
	for (const hole of holes) wall(rest, hole, depth, true);
	return { top, rest };
}

/** A flat face about its centre, looking up. */
export function quadSolid(width: number, depth: number): Solid {
	const solid = empty();
	const [x, z] = [width / 2, depth / 2];
	const v = [
		[-x, -z],
		[x, -z],
		[x, z],
		[-x, z]
	].map(([px, pz]) => vertex(solid, px, 0, pz, 0, 1, 0));
	solid.uv = [0, 0, 1, 0, 1, 1, 0, 1];
	quad(solid, v[0], v[1], v[2], v[3]);
	return solid;
}

/**
 * A piece as its solids: `painted` is the face its texture is on, where it
 * has one, and `plain` the rest of it, in its own colour.
 */
export function pieceSolids(piece: Piece): { plain: Solid | null; painted: Solid | null } {
	switch (piece.shape) {
		case 'box':
			return { plain: boxSolid(piece.geometry.size, piece.geometry.bevel), painted: null };
		case 'cylinder': {
			const { radius, height, sides, open } = piece.geometry;
			const wall = [
				{ x: radius, y: -height / 2 },
				{ x: radius, y: height / 2 }
			];
			const profile = open ? wall : [{ x: 0, y: -height / 2 }, ...wall, { x: 0, y: height / 2 }];
			return { plain: latheSolid(profile, sides), painted: null };
		}
		case 'sphere':
			return { plain: sphereSolid(piece.geometry), painted: null };
		case 'lathe':
			return { plain: latheSolid(piece.geometry.profile, piece.geometry.sides, piece.geometry.faceted), painted: null };
		case 'tube': {
			const { path, radius, sides, capped } = piece.geometry;
			return { plain: tubeSolid(path, radius, sides, capped), painted: null };
		}
		case 'extrude': {
			const { top, rest } = extrudeSolids(piece.geometry.outline, piece.geometry.depth, piece.geometry.holes);
			if (piece.geometry.texture) return { plain: rest, painted: top };
			const base = rest.position.length / 3;
			return {
				plain: {
					position: [...rest.position, ...top.position],
					normal: [...rest.normal, ...top.normal],
					uv: null,
					index: [...rest.index, ...top.index.map((i) => i + base)]
				},
				painted: null
			};
		}
		case 'quad': {
			const flat = quadSolid(piece.geometry.width, piece.geometry.depth);
			return piece.geometry.texture ? { plain: null, painted: flat } : { plain: flat, painted: null };
		}
	}
}
