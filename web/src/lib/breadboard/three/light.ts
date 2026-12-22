/**
 * The light the 3D board stands in: a small room with a large soft lamp
 * overhead and to the left, a long strip on the far side and a dim one near,
 * rendered once and filtered, so metal has something to reflect and a dark
 * part has an edge. And the one light that casts shadows, from that lamp.
 */

import {
	BackSide,
	BoxGeometry,
	Color,
	DirectionalLight,
	Mesh,
	MeshBasicMaterial,
	PMREMGenerator,
	Scene,
	type WebGLRenderer,
	type WebGLRenderTarget
} from 'three';
import type { Rect } from '../../canvas/geometry';
import { MM } from './space';

/** Where the key light is, from what it lights. */
const KEY = [-0.5, 1, 0.42] as const;

/** The side of the shadow map. */
const SHADOW_SIZE = 2048;

/** The tallest thing on a table: a wire's arch. */
const TALLEST = 60 * MM;

/** Each lamp: its size, where it is, and how bright. */
const LAMPS: ReadonlyArray<readonly [size: readonly [number, number, number], at: readonly [number, number, number], bright: number]> = [
	// Overhead and to the left, large: most of the light, and the highlight on every lens. Not right over
	// the board: seen from above, everything flat on it would shine.
	[[4.4, 0.1, 4], [-3, 4.8, 1.6], 10],
	// Along the far wall, high: what draws a line of light along the top of a dark part.
	[[8, 1, 0.1], [0, 3.4, -4.9], 6],
	// To the right, low and dim.
	[[0.1, 2, 4], [4.9, 1.6, 0.5], 1.6],
	// Behind the reader.
	[[8, 2.4, 0.1], [0, 1.6, 4.9], 2.2]
];

/** The room, seen from its middle, as an environment to light with. */
export function roomLight(renderer: WebGLRenderer): WebGLRenderTarget {
	const room = new Scene();
	const box = new BoxGeometry(1, 1, 1);
	const made: MeshBasicMaterial[] = [];
	const add = (size: readonly [number, number, number], at: readonly [number, number, number], colour: Color, inside = false) => {
		const material = new MeshBasicMaterial({ color: colour, toneMapped: false });
		if (inside) material.side = BackSide;
		made.push(material);
		const mesh = new Mesh(box, material);
		mesh.scale.set(...size);
		mesh.position.set(...at);
		room.add(mesh);
	};
	add([10, 10, 10], [0, 0, 0], new Color(0.38, 0.4, 0.44), true);
	// What is under things is the board and the table: darker than the walls.
	add([9.9, 0.1, 9.9], [0, -2, 0], new Color(0.2, 0.2, 0.21));
	for (const [size, at, bright] of LAMPS) add(size, at, new Color(bright, bright, bright * 1.02));
	const generator = new PMREMGenerator(renderer);
	// No blur of its own first: the filter for each roughness is one, and with no GPU a second takes half a second.
	const target = generator.fromScene(room, 0, 0.1, 30);
	generator.dispose();
	box.dispose();
	for (const material of made) material.dispose();
	return target;
}

/** The light that casts shadows. */
export function keyLight(): DirectionalLight {
	const key = new DirectionalLight('#fffaf2', 1.7);
	key.castShadow = true;
	key.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
	key.shadow.radius = 3;
	key.shadow.bias = -0.0004;
	key.shadow.normalBias = 1.2;
	return key;
}

/** Aim the key light over a table, its shadows as fine as they can be and still take all of it in. */
export function aimKey(key: DirectionalLight, bounds: Rect): void {
	const [x, z] = [bounds.x + bounds.w / 2, bounds.y + bounds.h / 2];
	const reach = Math.hypot(bounds.w, bounds.h) / 2 + TALLEST;
	const far = 2 * reach + TALLEST;
	const length = Math.hypot(...KEY);
	key.target.position.set(x, 0, z);
	key.position.set(x + (KEY[0] / length) * far, (KEY[1] / length) * far, z + (KEY[2] / length) * far);
	key.target.updateMatrixWorld();
	const { camera } = key.shadow;
	[camera.left, camera.right, camera.top, camera.bottom] = [-reach, reach, reach, -reach];
	camera.near = 1;
	camera.far = 2 * far;
	camera.updateProjectionMatrix();
}
