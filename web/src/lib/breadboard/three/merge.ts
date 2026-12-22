/**
 * Many pieces as one mesh's vertices, each in its place, so a board of any
 * size is drawn in a few calls. What a material would say of each piece, its
 * colour and how it shines, is said by its vertices instead.
 *
 * Plain arrays, no GPU.
 */

import { Color, Quaternion, Vector3 } from 'three';
import type { Piece, PieceMaterial } from './pieces';
import { pieceSolids, type Solid } from './solids';

export interface Merged {
	position: Float32Array;
	normal: Float32Array;
	/** Red, green and blue, linear, as the light is worked out in. */
	color: Float32Array;
	/** Two a vertex: how rough it is, and whether it is metal. */
	finish: Float32Array;
	/** Into the texture, for painted faces; the vertical from the bottom up, as a texture is read. */
	uv: Float32Array;
	index: Uint32Array;
}

/** How rough each material is, and whether it is metal. */
const FINISH: Partial<Record<PieceMaterial, readonly [number, number]>> = {
	plastic: [0.5, 0],
	gloss: [0.24, 0],
	metal: [0.3, 1]
};
const DULL = [0.6, 0] as const;

/** The solids to join: each with the piece it is of, and the part of a texture it shows. */
export interface Part {
	piece: Piece;
	solid: Solid;
	/** Whether it is the face a texture is on. */
	painted: boolean;
}

/** A piece's solids as parts to join. */
export function partsOf(piece: Piece): Part[] {
	const { plain, painted } = pieceSolids(piece);
	const parts: Part[] = [];
	if (plain) parts.push({ piece, solid: plain, painted: false });
	if (painted) parts.push({ piece, solid: painted, painted: true });
	return parts;
}

/** The parts joined. `inkOf` gives a part's colour, where it is not its piece's own. */
export function merge(parts: readonly Part[], inkOf: (part: Part) => string = (part) => part.piece.colour): Merged {
	const vertices = parts.reduce((sum, { solid }) => sum + solid.position.length / 3, 0);
	const corners = parts.reduce((sum, { solid }) => sum + solid.index.length, 0);
	const out: Merged = {
		position: new Float32Array(3 * vertices),
		normal: new Float32Array(3 * vertices),
		color: new Float32Array(3 * vertices),
		finish: new Float32Array(2 * vertices),
		uv: new Float32Array(2 * vertices),
		index: new Uint32Array(corners)
	};
	const v = new Vector3();
	const q = new Quaternion();
	const inks = new Map<string, Color>();
	let base = 0;
	let corner = 0;
	for (const part of parts) {
		const { piece, solid, painted } = part;
		const count = solid.position.length / 3;
		// A wire's path is in the scene already: it is where its points are.
		const still = piece.shape === 'tube';
		const [x, y, z] = still ? [0, 0, 0] : piece.at.position;
		const turned = !still && piece.at.quaternion !== undefined;
		if (turned) q.set(...piece.at.quaternion!);
		const name = inkOf(part);
		let ink = inks.get(name);
		if (!ink) inks.set(name, (ink = new Color(name)));
		const [rough, metal] = FINISH[piece.material] ?? DULL;
		const texture = painted && (piece.shape === 'quad' || piece.shape === 'extrude') ? piece.geometry.texture : undefined;
		const [left, top, right, bottom] = texture?.region ?? [0, 0, 1, 1];
		for (let i = 0; i < count; i++) {
			const at = 3 * (base + i);
			v.set(solid.position[3 * i], solid.position[3 * i + 1], solid.position[3 * i + 2]);
			if (turned) v.applyQuaternion(q);
			out.position[at] = v.x + x;
			out.position[at + 1] = v.y + y;
			out.position[at + 2] = v.z + z;
			v.set(solid.normal[3 * i], solid.normal[3 * i + 1], solid.normal[3 * i + 2]);
			if (turned) v.applyQuaternion(q);
			out.normal[at] = v.x;
			out.normal[at + 1] = v.y;
			out.normal[at + 2] = v.z;
			out.color[at] = ink.r;
			out.color[at + 1] = ink.g;
			out.color[at + 2] = ink.b;
			const flat = 2 * (base + i);
			out.finish[flat] = rough;
			out.finish[flat + 1] = metal;
			if (solid.uv) {
				out.uv[flat] = left + solid.uv[2 * i] * (right - left);
				out.uv[flat + 1] = 1 - (top + solid.uv[2 * i + 1] * (bottom - top));
			}
		}
		for (const i of solid.index) out.index[corner++] = base + i;
		base += count;
	}
	return out;
}

/** Merged blocks one after another, as if their parts had been merged together. */
export function concat(blocks: readonly Merged[]): Merged {
	const total = (pick: (block: Merged) => ArrayLike<number>) => blocks.reduce((sum, block) => sum + pick(block).length, 0);
	const out: Merged = {
		position: new Float32Array(total((b) => b.position)),
		normal: new Float32Array(total((b) => b.normal)),
		color: new Float32Array(total((b) => b.color)),
		finish: new Float32Array(total((b) => b.finish)),
		uv: new Float32Array(total((b) => b.uv)),
		index: new Uint32Array(total((b) => b.index))
	};
	let vertices = 0;
	let corners = 0;
	let at = { position: 0, finish: 0 };
	for (const block of blocks) {
		out.position.set(block.position, at.position);
		out.normal.set(block.normal, at.position);
		out.color.set(block.color, at.position);
		out.finish.set(block.finish, at.finish);
		out.uv.set(block.uv, at.finish);
		for (let i = 0; i < block.index.length; i++) out.index[corners + i] = block.index[i] + vertices;
		vertices += block.position.length / 3;
		corners += block.index.length;
		at = { position: at.position + block.position.length, finish: at.finish + block.finish.length };
	}
	return out;
}
