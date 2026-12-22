/**
 * A thing in the 3D scene as a list of pieces: what a test reads, and what
 * the stage draws.
 *
 * Pieces are plain data, with no three.js type in them. Turning them into
 * meshes is the stage's work. That gives the 3D view what the recording
 * painter gives the flat one: something a test can read without a GPU.
 */

import type { Vec2 } from '../../canvas/geometry';
import type { Vec3 } from './space';

/** A turn, as a unit quaternion: x, y, z, w. */
export type Quat = readonly [number, number, number, number];

export interface Transform {
	/** Where the piece's centre is, in the scene. */
	position: Vec3;
	quaternion?: Quat;
}

/**
 * - `plastic`: shaded by the light.
 * - `metal`: a leg, a pin.
 * - `lens`: an LED's body, which can glow.
 * - `print`: a flat face with a painted texture.
 * - `shadow`: a soft dark patch on the table under a thing that sits on it.
 * - `mark`: what the editor marks a thing with, in its own colour whatever the light.
 */
export type PieceMaterial = 'plastic' | 'metal' | 'lens' | 'print' | 'shadow' | 'mark';

/** A painted texture by name, and the part of it a face shows: left, top, right, bottom, each 0 to 1. */
export interface PieceTexture {
	name: string;
	region: readonly [number, number, number, number];
}

interface PieceBase {
	at: Transform;
	material: PieceMaterial;
	colour: string;
	/** Set by the run: the light it gives off, as red, green and blue from 0. */
	emissive?: Vec3;
	/** A piece that moves or changes during a run: a button's cap, a pot's shaft, an LED's lens. */
	role?: 'cap' | 'shaft' | 'lens';
	/** For a lens that is one of a board's own lights: its name, `L` or `ON`. */
	light?: string;
	/** Set where a thing is marked: the colour its painted face is tinted towards, which its own colour cannot say. */
	tint?: string;
}

export type Piece = PieceBase &
	(
		| { shape: 'box'; geometry: { size: Vec3 } }
		/** Its axis is up until it is turned. Open: with no end faces, for a wire. */
		| { shape: 'cylinder'; geometry: { radius: number; height: number; sides: number; open?: boolean } }
		/** A dome is the upper half, its flat face down. `squash` scales it along x, y and z. Coarse: with fewer faces, for a small one. */
		| { shape: 'sphere'; geometry: { radius: number; dome?: boolean; squash?: Vec3; coarse?: boolean } }
		/** A round wire along a path of scene points; its position is not used. */
		| { shape: 'tube'; geometry: { path: Vec3[]; radius: number; sides: number } }
		/**
		 * An outline on the table, in table points from the piece's position,
		 * raised by a depth. A texture is on its top, its region over the box
		 * around the outline.
		 */
		| { shape: 'extrude'; geometry: { outline: Vec2[]; depth: number; texture?: PieceTexture } }
		/** A flat face that looks up: so wide along x and so deep along z. */
		| { shape: 'quad'; geometry: { width: number; depth: number; texture?: PieceTexture } }
	);

/** What is drawn as one thing: a board, a part that holds sockets, a part, a jumper. */
export interface SceneItem {
	id: string;
	kind: 'board' | 'holder' | 'part' | 'jumper';
	pieces: Piece[];
}

/** The holes of one board or one set of headers: flat marks, one instance each. */
export interface HoleSet {
	/** The board or the part they are on. */
	holder: string;
	/** Each hole's `holeKey`, in the order of `points`. */
	keys: string[];
	/** Each hole's centre, a little above the face it is in. */
	points: Vec3[];
	/** The side of one, in scene units. */
	size: number;
}

/** How far a flat mark sits above the face it is on, so the two never share a depth. */
export const SKIN = 0.3;

/** Sides of a round body, and of a thin wire. */
export const ROUND_SIDES = 20;
export const WIRE_SIDES = 8;

/** Sides and rings of a sphere, pole to pole; fewer of both for a coarse one. */
const SPHERE = { sides: ROUND_SIDES, rings: 10 };
const COARSE_SPHERE = { sides: 12, rings: 6 };

/** How a sphere is cut into faces, for the stage and for the count: a dome has half the rings. */
export function sphereDetail(geometry: { dome?: boolean; coarse?: boolean }): { sides: number; rings: number } {
	const { sides, rings } = geometry.coarse ? COARSE_SPHERE : SPHERE;
	return { sides, rings: geometry.dome ? rings / 2 : rings };
}

/** The turn that takes the up axis to a direction. */
export function turnTo(direction: Vec3): Quat {
	const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
	const [x, y, z] = [direction[0] / length, direction[1] / length, direction[2] / length];
	// Straight down has no shortest turn: half a turn about x.
	if (y < -1 + 1e-9) return [1, 0, 0, 0];
	const w = 1 + y;
	const norm = Math.hypot(z, -x, w);
	return [z / norm, 0, -x / norm, w / norm];
}

/** A straight wire between two scene points. */
export function wire(from: Vec3, to: Vec3, radius: number, material: PieceMaterial, colour: string): Piece {
	const along: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
	return {
		shape: 'cylinder',
		geometry: { radius, height: Math.hypot(along[0], along[1], along[2]), sides: WIRE_SIDES, open: true },
		at: { position: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2], quaternion: turnTo(along) },
		material,
		colour
	};
}

/** A box by its low corner on the table, its footprint and the two heights it is between. */
export function slab(x: number, z: number, w: number, d: number, bottom: number, top: number, colour: string): Piece {
	return {
		shape: 'box',
		geometry: { size: [w, top - bottom, d] },
		at: { position: [x + w / 2, (bottom + top) / 2, z + d / 2] },
		material: 'plastic',
		colour
	};
}

/** How many triangles a piece is drawn with: what the budget counts. */
export function pieceTriangles(piece: Piece): number {
	switch (piece.shape) {
		case 'box':
			return 12;
		case 'cylinder':
			return piece.geometry.sides * (piece.geometry.open ? 2 : 4);
		case 'sphere': {
			// Each pole is a fan, every other ring two triangles a side; a dome has one pole.
			const { sides, rings } = sphereDetail(piece.geometry);
			return piece.geometry.dome ? sides * (2 * rings - 1) : 2 * sides * (rings - 1);
		}
		case 'tube':
			return 2 * piece.geometry.sides * (piece.geometry.path.length - 1);
		case 'extrude':
			return 4 * piece.geometry.outline.length - 4;
		case 'quad':
			return 2;
	}
}

/** A straight wire with closed ends, a radius longer at its far end: two that meet at a corner leave no gap. */
export function rod(from: Vec3, to: Vec3, radius: number, material: PieceMaterial, colour: string): Piece {
	const along: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
	const length = Math.hypot(along[0], along[1], along[2]);
	const reach = length + radius;
	const f = length > 0 ? reach / (2 * length) : 0;
	return {
		shape: 'cylinder',
		geometry: { radius, height: reach, sides: WIRE_SIDES },
		at: { position: [from[0] + along[0] * f, from[1] + along[1] * f, from[2] + along[2] * f], quaternion: turnTo(along) },
		material,
		colour
	};
}

/** A soft dark patch on the table under a footprint, a margin wider all round. */
export function shadow(x: number, z: number, w: number, d: number, margin: number): Piece {
	return {
		shape: 'quad',
		geometry: { width: w + 2 * margin, depth: d + 2 * margin },
		at: { position: [x + w / 2, SKIN, z + d / 2] },
		material: 'shadow',
		colour: '#000000'
	};
}
