/**
 * The camera over the 3D board: a target on the table, a turn about it, a
 * tilt, and a distance.
 *
 * Plain numbers, with no DOM and no renderer, so orbit, pan, zoom, the
 * presets and the ray under a pointer are all checked without a browser. The
 * stage copies the frame this gives into its own camera.
 *
 * The axes are built from the turn and the tilt here, not from "look at with
 * up = Y", which has no answer when the camera looks straight down.
 */

import type { Rect, Vec2 } from '../../canvas/geometry';
import { PITCH } from '../board';
import { MM, SOCKET_TOP, type Vec3 } from './space';

/** The vertical field of view: enough depth to read height, little enough that the far rows are not squeezed. */
export const FIELD_OF_VIEW = (35 * Math.PI) / 180;

/** The steepest the camera lies, from straight down: it never goes under the table. */
export const MAX_TILT = (80 * Math.PI) / 180;

/** How far past the table's bounds the target may go. */
const TARGET_MARGIN = 10 * PITCH;

/** The narrowest view, in holes across it. */
const CLOSEST_HOLES = 8;

/** The furthest view, in fits. */
const FURTHEST_FITS = 3;

/** Clear space kept around what a fit frames, as a part of the view. */
const FIT_MARGIN = 0.08;

/** How high the things on the table stand, for a fit: the Uno's headers and a part on them. */
const FIT_HEIGHT = SOCKET_TOP + 12 * MM;

export interface Pose {
	/** The point on the table the camera looks at. */
	target: Vec2;
	/** Radians about the vertical; 0 looks from the front, as the flat view does. */
	turn: number;
	/** Radians from straight down. */
	tilt: number;
	/** From the target to the eye. */
	distance: number;
}

export interface ViewSize {
	width: number;
	height: number;
}

/** Where the camera is and which way its axes point, in the scene. */
export interface Frame {
	eye: Vec3;
	/** To the right of the screen. */
	right: Vec3;
	/** Up the screen. */
	up: Vec3;
	/** Out of the screen, from the target to the eye. */
	back: Vec3;
}

export interface Ray {
	origin: Vec3;
	direction: Vec3;
}

export type Preset = 'top' | 'angle' | 'low' | 'fit';

/** The tilt of each preset that has one; every one of them faces the front. */
export const PRESET_TILT: Readonly<Record<Exclude<Preset, 'fit'>, number>> = {
	top: 0,
	angle: (50 * Math.PI) / 180,
	low: (72 * Math.PI) / 180
};

const clamp = (value: number, lo: number, hi: number) => Math.min(Math.max(value, lo), hi);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3, scale = 1): Vec3 => [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale];

/** The camera's axes for a turn and a tilt: a right-handed frame, `up` being `back × right`. */
function axes(turn: number, tilt: number): Pick<Frame, 'right' | 'up' | 'back'> {
	const [st, ct] = [Math.sin(tilt), Math.cos(tilt)];
	const [sa, ca] = [Math.sin(turn), Math.cos(turn)];
	return {
		right: [ca, 0, -sa],
		up: [-ct * sa, st, -ct * ca],
		back: [st * sa, ct, st * ca]
	};
}

/** Where the camera is for a pose. */
export function frameOf(pose: Pose): Frame {
	const { right, up, back } = axes(pose.turn, pose.tilt);
	const eye: Vec3 = [pose.target.x + back[0] * pose.distance, back[1] * pose.distance, pose.target.y + back[2] * pose.distance];
	return { eye, right, up, back };
}

/** Half the view's extent at distance 1, across and up. */
function halfExtent(size: ViewSize): { x: number; y: number } {
	const y = Math.tan(FIELD_OF_VIEW / 2);
	return { x: (y * size.width) / Math.max(size.height, 1), y };
}

/** The ray from the eye through a point of the view, in CSS pixels from its top-left corner. */
export function rayAt(pose: Pose, size: ViewSize, screen: Vec2): Ray {
	const { eye, right, up, back } = frameOf(pose);
	const half = halfExtent(size);
	const x = ((2 * screen.x) / size.width - 1) * half.x;
	const y = (1 - (2 * screen.y) / size.height) * half.y;
	const direction: Vec3 = [
		right[0] * x + up[0] * y - back[0],
		right[1] * x + up[1] * y - back[1],
		right[2] * x + up[2] * y - back[2]
	];
	const length = Math.hypot(...direction);
	return { origin: eye, direction: [direction[0] / length, direction[1] / length, direction[2] / length] };
}

/** Where a ray meets the level plane at a height, or null when it runs away from it. */
export function planeHit(ray: Ray, height = 0): Vec3 | null {
	if (Math.abs(ray.direction[1]) < 1e-9) return null;
	const t = (height - ray.origin[1]) / ray.direction[1];
	return t > 0 ? add(ray.origin, ray.direction, t) : null;
}

/** Where a scene point is in the view, in CSS pixels, and how far in front of the eye; null behind it. */
export function projectPoint(pose: Pose, size: ViewSize, point: Vec3): { x: number; y: number; depth: number } | null {
	const { eye, right, up, back } = frameOf(pose);
	const from: Vec3 = [point[0] - eye[0], point[1] - eye[1], point[2] - eye[2]];
	const depth = -dot(from, back);
	if (depth <= 1e-9) return null;
	const half = halfExtent(size);
	return {
		x: ((dot(from, right) / depth / half.x + 1) / 2) * size.width,
		y: ((1 - dot(from, up) / depth / half.y) / 2) * size.height,
		depth
	};
}

/** World units a CSS pixel covers at a distance from the eye: what a tolerance in pixels is there. */
export function unitAt(size: ViewSize, depth: number): number {
	return (2 * depth * Math.tan(FIELD_OF_VIEW / 2)) / Math.max(size.height, 1);
}

/**
 * The pose that frames a rectangle of the table, and what stands on it, at a
 * turn and a tilt: the nearest the camera can be with every corner in view,
 * and what it frames in the middle.
 */
export function fitPose(bounds: Rect, size: ViewSize, turn: number, tilt: number): Pose {
	const { right, up, back } = axes(turn, tilt);
	// The corners are kept inside the view less its margin.
	const half = halfExtent(size);
	const hx = half.x * (1 - FIT_MARGIN);
	const hy = half.y * (1 - FIT_MARGIN);
	// Each corner in the camera's own axes. The eye is found in them too: for
	// every corner, |corner - eye| across is at most the depth between them
	// times the half extent, and the same up and down.
	let [a, b, c, d] = [-Infinity, -Infinity, -Infinity, -Infinity];
	for (const x of [bounds.x, bounds.x + bounds.w]) {
		for (const z of [bounds.y, bounds.y + bounds.h]) {
			for (const y of [0, FIT_HEIGHT]) {
				const corner: Vec3 = [x, y, z];
				const [cx, cy, cz] = [dot(corner, right), dot(corner, up), dot(corner, back)];
				a = Math.max(a, cx + cz * hx);
				b = Math.max(b, -cx + cz * hx);
				c = Math.max(c, cy + cz * hy);
				d = Math.max(d, -cy + cz * hy);
			}
		}
	}
	const ex = (a - b) / 2;
	const ey = (c - d) / 2;
	const ez = Math.max((a + b) / (2 * hx), (c + d) / (2 * hy));
	const eye: Vec3 = [
		right[0] * ex + up[0] * ey + back[0] * ez,
		right[1] * ex + up[1] * ey + back[1] * ez,
		right[2] * ex + up[2] * ey + back[2] * ez
	];
	// The target is where the eye looks at the table.
	const distance = eye[1] / back[1];
	return { target: { x: eye[0] - back[0] * distance, y: eye[2] - back[2] * distance }, turn, tilt, distance };
}

/** A pose part of the way from one to another, for a preset that moves. The turn goes the short way round. */
export function mixPose(from: Pose, to: Pose, t: number): Pose {
	const mix = (a: number, b: number) => a + (b - a) * t;
	let turn = (to.turn - from.turn) % (2 * Math.PI);
	if (turn > Math.PI) turn -= 2 * Math.PI;
	if (turn < -Math.PI) turn += 2 * Math.PI;
	return {
		target: { x: mix(from.target.x, to.target.x), y: mix(from.target.y, to.target.y) },
		turn: from.turn + turn * t,
		tilt: mix(from.tilt, to.tilt),
		distance: mix(from.distance, to.distance)
	};
}

/**
 * The camera, and the gestures that move it. It cannot be lost: the tilt
 * stops short of the table, the distance between eight holes across and
 * three fits, and the target near the table.
 */
export class OrbitRig {
	pose: Pose = { target: { x: 0, y: 0 }, turn: 0, tilt: PRESET_TILT.angle, distance: 1000 };
	size: ViewSize = { width: 1, height: 1 };
	/** What a fit frames, and what the target is kept near. */
	bounds: Rect = { x: 0, y: 0, w: 1, h: 1 };

	get frame(): Frame {
		return frameOf(this.pose);
	}

	ray(screen: Vec2): Ray {
		return rayAt(this.pose, this.size, screen);
	}

	project(point: Vec3): { x: number; y: number; depth: number } | null {
		return projectPoint(this.pose, this.size, point);
	}

	/** The pose a preset asks for: it frames the bounds; Fit keeps the turn and the tilt. */
	presetPose(preset: Preset): Pose {
		if (preset === 'fit') return fitPose(this.bounds, this.size, this.pose.turn, this.pose.tilt);
		return fitPose(this.bounds, this.size, 0, PRESET_TILT[preset]);
	}

	preset(preset: Preset): void {
		this.pose = this.presetPose(preset);
	}

	/** Turn about the target and tilt, in radians. */
	orbit(turn: number, tilt: number): void {
		this.pose = {
			...this.pose,
			turn: this.pose.turn + turn,
			tilt: clamp(this.pose.tilt + tilt, 0, MAX_TILT)
		};
	}

	/**
	 * Move over the table so the point that was under `from` is under `to`, both
	 * in CSS pixels, on the level plane at `height`: what a press on the top of
	 * a board grabbed is there, and not on the table beneath it.
	 */
	pan(from: Vec2, to: Vec2, height = 0): void {
		const was = planeHit(this.ray(from), height);
		const now = planeHit(this.ray(to), height);
		if (!was || !now) return;
		this.moveTarget({ x: this.pose.target.x + was[0] - now[0], y: this.pose.target.y + was[2] - now[2] });
	}

	/** Move the target by an amount of the table. */
	panBy(dx: number, dy: number): void {
		this.moveTarget({ x: this.pose.target.x + dx, y: this.pose.target.y + dy });
	}

	/**
	 * Go nearer or further by a factor of the distance, below 1 for nearer.
	 * With an anchor, a point of the view in CSS pixels, what is under it on
	 * the table stays under it.
	 */
	dolly(factor: number, anchor?: Vec2): void {
		const { min, max } = this.limits();
		// The furthest it goes changes with the turn and the tilt, so a turn can
		// leave it past a limit. A step toward that limit then stays where it is: it never jumps back.
		const from = this.pose.distance;
		const distance = factor >= 1 ? Math.max(from, Math.min(from * factor, max)) : Math.min(from, Math.max(from * factor, min));
		const scale = distance / this.pose.distance;
		const held = anchor && planeHit(this.ray(anchor));
		const target = held
			? { x: held[0] + (this.pose.target.x - held[0]) * scale, y: held[2] + (this.pose.target.y - held[2]) * scale }
			: this.pose.target;
		this.pose = { ...this.pose, distance };
		this.moveTarget(target);
	}

	/** The nearest and the furthest the camera goes at this turn and tilt. */
	limits(): { min: number; max: number } {
		const half = halfExtent(this.size);
		const min = (CLOSEST_HOLES * PITCH) / (2 * half.x);
		const fit = fitPose(this.bounds, this.size, this.pose.turn, this.pose.tilt).distance;
		return { min, max: Math.max(fit * FURTHEST_FITS, min) };
	}

	private moveTarget(target: Vec2): void {
		const { x, y, w, h } = this.bounds;
		this.pose = {
			...this.pose,
			target: {
				x: clamp(target.x, x - TARGET_MARGIN, x + w + TARGET_MARGIN),
				y: clamp(target.y, y - TARGET_MARGIN, y + h + TARGET_MARGIN)
			}
		};
	}
}
