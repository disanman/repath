/**
 * From a pointer to the model, in 3D: where on the table a ray lands, and
 * what it meets first.
 *
 * The two are found apart. *Where* is the ray's hit with the top of a board
 * or of a run of sockets, or with the table: a point the flat view's own
 * `holeAt` then snaps to a hole. *What* is a `Pick`, as the flat tools have
 * it: an end the ray passes within reach of, else the nearest body or wire
 * along the ray, else the hole at the landing.
 *
 * Bodies and wires are tested as boxes, balls and capsules made from the
 * pieces they are drawn from, so what is picked is what is seen. Pure: no
 * GPU, and no read of the screen.
 *
 * Ends come before everything, as in the flat `pickAt`: an end under a body
 * can still be taken hold of.
 */

import type { Point, Schematic } from '../../schematic/model';
import { PITCH } from '../board';
import type { Pick } from '../edit';
import type { Breadboard, LegEnd } from '../lower';
import { BOARD_BODY, holeAt, type Table } from '../table';
import { unitAt, type Ray, type ViewSize } from './camera';
import { headerRuns } from './models/holder';
import { bendPlaces, jumperLift, plugEnd } from './models/jumper';
import type { Piece, Quat } from './pieces';
import type { BoardScene } from './scene';
import { BOARD_TOP, SOCKET_TOP, endScenePoint, type Vec3 } from './space';

export interface PickInput {
	schematic: Schematic;
	breadboard: Breadboard;
	table: Table;
	scene: BoardScene;
}

/** Where a ray lands: a point of the table, the height of what it is on, and how far along the ray. */
export interface Landing {
	point: Point;
	height: number;
	distance: number;
	/** The board or the part whose top it is on; null on the table. */
	holder: string | null;
}

/** What a ray meets, and where it lands whatever it meets. */
export interface Picked {
	pick: Pick | null;
	/** How far along the ray the pick is; the landing's distance for a hole. */
	distance: number | null;
	landing: Landing | null;
	/**
	 * For an end: whether a body or a wire is in front of it. It can still be
	 * taken hold of, as on the flat board, but it is not what is seen there.
	 */
	hidden: boolean;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (ray: Ray, t: number): Vec3 => [
	ray.origin[0] + ray.direction[0] * t,
	ray.origin[1] + ray.direction[1] * t,
	ray.origin[2] + ray.direction[2] * t
];

/** A vector turned by a quaternion. */
function turn(v: Vec3, q: Quat | undefined): Vec3 {
	if (!q) return v;
	const [x, y, z, w] = q;
	const t: Vec3 = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
	return [
		v[0] + w * t[0] + (y * t[2] - z * t[1]),
		v[1] + w * t[1] + (z * t[0] - x * t[2]),
		v[2] + w * t[2] + (x * t[1] - y * t[0])
	];
}

/** How far along a ray it crosses a height going down, or null for one that does not. */
function crossing(ray: Ray, height: number): number | null {
	if (ray.direction[1] >= -1e-9) return null;
	const t = (height - ray.origin[1]) / ray.direction[1];
	return t > 0 ? t : null;
}

/**
 * Where a ray lands: on the nearest top of a board or of a run of sockets
 * that it hits, or failing those on the table. Null for a ray that looks
 * over the horizon.
 */
export function landing(ray: Ray, input: Omit<PickInput, 'scene'>): Landing | null {
	let best: Landing | null = null;
	const offer = (height: number, holder: string, inside: (x: number, z: number) => boolean) => {
		const t = crossing(ray, height);
		if (t === null || (best && t >= best.distance)) return;
		const at = along(ray, t);
		if (inside(at[0], at[2])) best = { point: { x: at[0], y: at[2] }, height, distance: t, holder };
	};
	for (const board of input.breadboard.boards) {
		const x = board.x + BOARD_BODY.x;
		const y = board.y + BOARD_BODY.y;
		offer(BOARD_TOP, board.id, (px, pz) => px >= x && px <= x + BOARD_BODY.w && pz >= y && pz <= y + BOARD_BODY.h);
	}
	const instances = new Map(input.schematic.instances.map((i) => [i.id, i] as const));
	for (const [id, centre] of input.table.holders) {
		const instance = instances.get(id);
		if (!instance) continue;
		for (const run of headerRuns(instance)) {
			const x = centre.x + run.x - PITCH / 2;
			const y = centre.y + run.y - PITCH / 2;
			offer(SOCKET_TOP, id, (px, pz) => px >= x && px <= x + run.count * PITCH && pz >= y && pz <= y + PITCH);
		}
	}
	if (best) return best;
	const t = crossing(ray, 0);
	if (t === null) return null;
	const at = along(ray, t);
	return { point: { x: at[0], y: at[2] }, height: 0, distance: t, holder: null };
}

/** How near a ray passes a point, and how far along it is then. */
function pastPoint(ray: Ray, point: Vec3): { distance: number; gap: number } {
	const t = Math.max(dot(sub(point, ray.origin), ray.direction), 0);
	const at = along(ray, t);
	return { distance: t, gap: Math.hypot(at[0] - point[0], at[1] - point[1], at[2] - point[2]) };
}

/** How far along a ray it enters a ball, or null. */
function hitBall(ray: Ray, centre: Vec3, radius: number): number | null {
	const { distance, gap } = pastPoint(ray, centre);
	if (gap > radius) return null;
	return Math.max(distance - Math.sqrt(radius * radius - gap * gap), 0);
}

/** How far along a ray it comes within a radius of a segment, or null: a capsule, near enough at its ends. */
function hitCapsule(ray: Ray, a: Vec3, b: Vec3, radius: number): number | null {
	const d = sub(b, a);
	const length = dot(d, d);
	if (length < 1e-12) return hitBall(ray, a, radius);
	// The nearest points of the ray and the segment.
	const w = sub(ray.origin, a);
	const along1 = dot(ray.direction, d);
	const denominator = length - along1 * along1;
	let s = denominator > 1e-12 ? (dot(w, d) - dot(w, ray.direction) * along1) / denominator : 0;
	s = Math.min(Math.max(s, 0), 1);
	const on: Vec3 = [a[0] + d[0] * s, a[1] + d[1] * s, a[2] + d[2] * s];
	return hitBall(ray, on, radius);
}

/** How far along a ray it enters a box about a centre, turned by a quaternion, or null. */
function hitBox(ray: Ray, centre: Vec3, half: Vec3, quaternion: Quat | undefined): number | null {
	// Into the box's own frame, where it is square to the axes.
	const back: Quat | undefined = quaternion && [-quaternion[0], -quaternion[1], -quaternion[2], quaternion[3]];
	const origin = turn(sub(ray.origin, centre), back);
	const direction = turn(ray.direction, back);
	let near = 0;
	let far = Infinity;
	for (let axis = 0; axis < 3; axis++) {
		if (Math.abs(direction[axis]) < 1e-12) {
			if (Math.abs(origin[axis]) > half[axis]) return null;
			continue;
		}
		const one = (-half[axis] - origin[axis]) / direction[axis];
		const two = (half[axis] - origin[axis]) / direction[axis];
		near = Math.max(near, Math.min(one, two));
		far = Math.min(far, Math.max(one, two));
		if (near > far) return null;
	}
	return near;
}

/**
 * How far along a ray it meets a piece, or null. `reach` widens a wire or a
 * leg, which is too thin to aim at; a body is met where it is.
 */
export function hitPiece(ray: Ray, piece: Piece, reach = 0): number | null {
	const at = piece.at.position;
	switch (piece.shape) {
		case 'box': {
			const [w, h, d] = piece.geometry.size;
			return hitBox(ray, at, [w / 2, h / 2, d / 2], piece.at.quaternion);
		}
		case 'cylinder': {
			const { radius, height } = piece.geometry;
			// A wire is a capsule; a wide one is the box round it, which has its flat ends.
			if (height > 4 * radius) {
				const half = turn([0, height / 2, 0], piece.at.quaternion);
				return hitCapsule(ray, sub(at, half), [at[0] + half[0], at[1] + half[1], at[2] + half[2]], radius + reach);
			}
			return hitBox(ray, at, [radius, height / 2, radius], piece.at.quaternion);
		}
		case 'sphere': {
			const { radius, dome, squash } = piece.geometry;
			if (!squash && !dome) return hitBall(ray, at, radius);
			const s = squash ?? [1, 1, 1];
			// A dome is the upper half: the box round it starts at its flat face.
			const half: Vec3 = [radius * s[0], (radius * s[1]) / (dome ? 2 : 1), radius * s[2]];
			const lift = turn([0, dome ? half[1] : 0, 0], piece.at.quaternion);
			return hitBox(ray, [at[0] + lift[0], at[1] + lift[1], at[2] + lift[2]], half, piece.at.quaternion);
		}
		case 'lathe': {
			// The box round it, which is where it is within a corner's width.
			const { profile } = piece.geometry;
			const heights = profile.map((p) => p.y);
			const [low, high] = [Math.min(...heights), Math.max(...heights)];
			const radius = Math.max(...profile.map((p) => p.x));
			const lift = turn([0, (low + high) / 2, 0], piece.at.quaternion);
			return hitBox(ray, [at[0] + lift[0], at[1] + lift[1], at[2] + lift[2]], [radius, (high - low) / 2, radius], piece.at.quaternion);
		}
		case 'tube': {
			const { path, radius } = piece.geometry;
			let best: number | null = null;
			for (let i = 1; i < path.length; i++) {
				const t = hitCapsule(ray, path[i - 1], path[i], radius + reach);
				if (t !== null && (best === null || t < best)) best = t;
			}
			return best;
		}
		case 'extrude': {
			const { outline, depth } = piece.geometry;
			const xs = outline.map((p) => p.x);
			const ys = outline.map((p) => p.y);
			const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
			const middle = turn([(x0 + x1) / 2, depth / 2, (y0 + y1) / 2], piece.at.quaternion);
			return hitBox(ray, [at[0] + middle[0], at[1] + middle[1], at[2] + middle[2]], [(x1 - x0) / 2, depth / 2, (y1 - y0) / 2], piece.at.quaternion);
		}
		case 'quad':
			// A print or a shadow: what it lies on is what is met.
			return null;
	}
}

/** How near a handle has to be, in pixels of the view. */
export const PICK_PIXELS = 6;

/**
 * The reach of a pointer in scene units, for a distance along its ray: so
 * many pixels of a view, as wide as they are that far away.
 */
export function reachAt(size: ViewSize, pixels = PICK_PIXELS): (distance: number) => number {
	return (distance) => pixels * unitAt(size, distance);
}

/**
 * What a ray meets. `reach` is how near an end has to be, in scene units,
 * for a distance along the ray: a pixel covers more of the table far away,
 * so the tolerance follows the depth.
 */
export function pickRay(ray: Ray, input: PickInput, reach: (distance: number) => number): Picked {
	const landed = landing(ray, input);
	const { table, breadboard, scene } = input;
	const ids = new Set(input.schematic.instances.map((i) => i.id));

	// Ends first: a handle at its real height that the ray passes within reach of. Of several, the nearest.
	let end: { pick: Pick; distance: number } | null = null;
	const handle = (point: Vec3 | null, pick: Pick) => {
		if (!point) return;
		const { distance, gap } = pastPoint(ray, point);
		if (gap <= reach(distance) && (!end || distance < end.distance)) end = { pick, distance };
	};
	const at = (legEnd: LegEnd) => endScenePoint(table, breadboard, legEnd);
	for (const placement of breadboard.placements) {
		if (!ids.has(placement.part)) continue;
		for (const [leg, legEnd] of Object.entries(placement.legs)) handle(at(legEnd), { kind: 'leg', part: placement.part, leg });
	}
	breadboard.jumpers.forEach((jumper, index) => {
		const from = at(jumper.from);
		const to = at(jumper.to);
		handle(from, { kind: 'jumper-end', jumper: jumper.id, end: 'from' });
		handle(to, { kind: 'jumper-end', jumper: jumper.id, end: 'to' });
		if (!from || !to) return;
		// A bend is taken hold of on the wire, where it pulls it.
		bendPlaces(from, to, jumper.bends ?? [], jumperLift(index)).forEach((point, i) => handle(point, { kind: 'bend', jumper: jumper.id, index: i }));
	});

	// Then bodies and wires together: the nearest along the ray, whichever kind it is.
	let body: { pick: Pick; distance: number; holder: boolean } | null = null;
	// A wire is widened by half the reach, as far away as where the ray lands.
	const wider = landed ? reach(landed.distance) / 2 : 0;
	for (const item of scene.items) {
		if (item.kind === 'board') continue;
		for (const [index, piece] of item.pieces.entries()) {
			const t = hitPiece(ray, piece, wider);
			if (t === null || (body && t >= body.distance)) continue;
			// The sleeve of a plug is the end, as seen: a press on it takes the end, not the wire.
			const end = item.kind === 'jumper' ? plugEnd(index) : null;
			const pick: Pick = item.kind !== 'jumper' ? { kind: 'part', part: item.id } : end ? { kind: 'jumper-end', jumper: item.id, end } : { kind: 'jumper', jumper: item.id };
			body = { pick, distance: t, holder: item.kind === 'holder' };
		}
	}

	// A hole is found on the top it is in: a point of the table beside a board is no hole of that board.
	const under = landed?.holder ? holeAt(table, breadboard, landed.point) : null;
	const hole = under && under.on === landed?.holder ? under : null;
	const found = end as { pick: Pick; distance: number } | null;
	const solid = body as { pick: Pick; distance: number; holder: boolean } | null;
	if (found) {
		// Its own leg or pin is met where the end is. Anything met well before that is in front of it.
		const hidden = solid !== null && solid.distance < found.distance - reach(found.distance);
		return { pick: found.pick, distance: found.distance, landing: landed, hidden };
	}
	if (solid) {
		// A socket is a hole to run a jumper from, not the board to pick up.
		const socket = solid.holder && hole && hole.on === (solid.pick as { part: string }).part;
		if (!socket) return { pick: solid.pick, distance: solid.distance, landing: landed, hidden: false };
	}
	if (hole && landed) return { pick: { kind: 'hole', end: hole }, distance: landed.distance, landing: landed, hidden: false };
	return { pick: null, distance: null, landing: landed, hidden: false };
}
