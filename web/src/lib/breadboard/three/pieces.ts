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
 * - `plastic`: moulded, with a dull sheen.
 * - `gloss`: smooth and shiny: lacquer, epoxy, a glazed label.
 * - `metal`: a leg, a pin, a shell.
 * - `lens`: an LED's body, which can glow.
 * - `print`: a flat face with a painted texture.
 * - `shadow`: a soft dark patch where a thing sits on another.
 * - `table`: what everything stands on.
 * - `mark`: what the editor marks a thing with, in its own colour whatever the light.
 */
export type PieceMaterial = 'plastic' | 'gloss' | 'metal' | 'lens' | 'print' | 'shadow' | 'table' | 'mark';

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
	/** For a lens: it is seen through, in its colour. */
	clear?: boolean;
	/** Set where a thing is marked: the colour its painted face is tinted towards, which its own colour cannot say. */
	tint?: string;
}

export type Piece = PieceBase &
	(
		/** A bevel rounds its edges: so far in from each side. */
		| { shape: 'box'; geometry: { size: Vec3; bevel?: number } }
		/** Its axis is up until it is turned. Open: with no end faces, for a wire. */
		| { shape: 'cylinder'; geometry: { radius: number; height: number; sides: number; open?: boolean } }
		/** A dome is the upper half, its flat face down. `squash` scales it along x, y and z. Coarse: with fewer faces, for a small one. */
		| { shape: 'sphere'; geometry: { radius: number; dome?: boolean; squash?: Vec3; coarse?: boolean } }
		/**
		 * A profile turned about the up axis: each point its distance from the
		 * axis and its height, from the bottom up the outside. A corner in it is
		 * an edge; a gentle bend is smooth. Faceted: with flat sides, as a nut has.
		 */
		| { shape: 'lathe'; geometry: { profile: Vec2[]; sides: number; faceted?: boolean } }
		/** A round wire along a path of scene points; its position is not used. Capped: with its ends closed. */
		| { shape: 'tube'; geometry: { path: Vec3[]; radius: number; sides: number; capped?: boolean } }
		/**
		 * An outline on the table, in table points from the piece's position,
		 * raised by a depth, with any holes cut through it. A texture is on
		 * its top, its region over the box around the outline; its sides and
		 * its underside are in its colour.
		 */
		| { shape: 'extrude'; geometry: { outline: Vec2[]; depth: number; holes?: Vec2[][]; texture?: PieceTexture } }
		/** A flat face that looks up until it is turned: so wide along x and so deep along z. Soft: it fades out over so much round its edge. */
		| { shape: 'quad'; geometry: { width: number; depth: number; texture?: PieceTexture; soft?: number } }
	);

/** A piece moved by so much, as it is turned. */
export function moved(piece: Piece, by: Vec3): Piece {
	const add = (p: Vec3): Vec3 => [p[0] + by[0], p[1] + by[1], p[2] + by[2]];
	// A wire is where its path is.
	if (piece.shape === 'tube') return { ...piece, geometry: { ...piece.geometry, path: piece.geometry.path.map(add) } };
	return { ...piece, at: { ...piece.at, position: add(piece.at.position) } };
}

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

/** Sides of a thin wire. */
export const WIRE_SIDES = 8;

/** Sides and rings of a sphere, pole to pole; fewer of both for a coarse one. */
const SPHERE = { sides: 24, rings: 10 };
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

/** The turn that stands a flat face up to look along a direction over the table, the top of what is on it at the top. */
export function upright(x: number, z: number): Quat {
	// A quarter turn about x stands it up looking along z, then a turn about the vertical.
	const half = Math.atan2(x, z) / 2;
	const [s, c] = [Math.sin(half) * Math.SQRT1_2, Math.cos(half) * Math.SQRT1_2];
	return [c, s, -s, c];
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

/** A box by its low corner on the table, its footprint and the two heights it is between; with a bevel, its edges rounded. */
export function slab(x: number, z: number, w: number, d: number, bottom: number, top: number, colour: string, bevel?: number): Piece {
	return {
		shape: 'box',
		geometry: { size: [w, top - bottom, d], ...(bevel ? { bevel } : {}) },
		at: { position: [x + w / 2, (bottom + top) / 2, z + d / 2] },
		material: 'plastic',
		colour
	};
}

/** How many triangles a piece is drawn with: what the budget counts. */
export function pieceTriangles(piece: Piece): number {
	switch (piece.shape) {
		case 'box':
			// Rounded, its twelve edges and eight corners are faces too.
			return piece.geometry.bevel ? 44 : 12;
		case 'cylinder':
			return piece.geometry.sides * (piece.geometry.open ? 2 : 4);
		case 'sphere': {
			// Each pole is a fan, every other ring two triangles a side; a dome has one pole.
			const { sides, rings } = sphereDetail(piece.geometry);
			return piece.geometry.dome ? sides * (2 * rings - 1) : 2 * sides * (rings - 1);
		}
		case 'lathe': {
			const { profile, sides } = piece.geometry;
			let count = 0;
			for (let i = 1; i < profile.length; i++) count += sides * (Number(profile[i - 1].x > 0) + Number(profile[i].x > 0));
			return count;
		}
		case 'tube': {
			const { sides, path, capped } = piece.geometry;
			return 2 * sides * (path.length - 1) + (capped ? 2 * (sides - 2) : 0);
		}
		case 'extrude': {
			const { outline, holes = [] } = piece.geometry;
			return 4 * (outline.length + holes.flat().length + holes.length - 1);
		}
		case 'quad':
			return 2;
	}
}

/**
 * A soft dark patch under a footprint, on the table or on what else holds it
 * up: darkest under the middle and gone a margin past the edge.
 */
export function shadow(x: number, z: number, w: number, d: number, margin: number, on = 0): Piece {
	return {
		shape: 'quad',
		geometry: { width: w + 2 * margin, depth: d + 2 * margin, soft: 2 * margin },
		at: { position: [x + w / 2, on + SKIN / 2, z + d / 2] },
		material: 'shadow',
		colour: '#000000'
	};
}
