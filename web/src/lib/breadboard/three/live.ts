/**
 * The run on the 3D board, from the same `LiveBoard` the flat view draws:
 * each hole tinted with its net's voltage, an LED's lens glowing by its
 * current or burnt, the Uno's own lights, and a push button's cap held down.
 *
 * Pure, as the scene is: what changes is given as pieces and plain numbers,
 * and the stage applies them to what it has drawn already, with no board made
 * again. Nothing here is computed that the flat view does not compute.
 */

import { voltageColour } from '../../schematic/animate';
import { CHAR, CRACK } from '../../schematic/dynamic';
import { ledColour, lightLevel } from '../../schematic/led';
import { chipOf, type Schematic } from '../../schematic/model';
import type { LiveBoard } from '../draw';
import type { Breadboard } from '../lower';
import { SKIN, pieceTriangles, type Piece } from './pieces';
import type { BoardScene } from './scene';
import { MM, surfaceHeight, type Vec3 } from './space';

/** How far a held push button's cap goes down. The real travel is 0.25 mm, which cannot be seen. */
export const CAP_TRAVEL = 0.6 * MM;

/** A soft round light. One that is not flat faces the camera. */
export interface Glow {
	at: Vec3;
	radius: number;
	/** Red, green and blue, 0 to 255. */
	rgb: readonly [number, number, number];
	alpha: number;
	/** Lying on what is under the light, so the light lands on something. */
	flat: boolean;
}

export interface LiveLook {
	/** The pieces that are not as the scene has them, by item, then by place in its pieces. */
	pieces: Map<string, Map<number, Piece>>;
	/** The colour of each tinted hole, by `holeKey`. */
	holes: Map<string, string>;
	glows: Glow[];
	/** Drawn besides: the crack in a burnt LED. */
	extras: Piece[];
	/** How lit each light is, 0 for one that is not: `D1`, or `U1.L` for a board's own. */
	lit: Map<string, number>;
}

export interface LiveSource {
	schematic: Schematic;
	breadboard: Breadboard;
	scene: BoardScene;
	holeNet: ReadonlyMap<string, number>;
}

/** How much of its colour a fully lit lens gives off: under 1, so the light on it still shapes it. */
export const LENS_GAIN = 0.75;

/**
 * What a lit lens gives off, each channel from 0: its colour by how lit it
 * is, going to white past three quarters, as the flat light's dot does.
 */
export function emissiveOf(rgb: readonly [number, number, number], lit: number): Vec3 {
	const level = Math.min(lit, 1) * LENS_GAIN;
	const hot = Math.max(lit - 0.75, 0) * 0.5;
	const channel = (value: number) => (value / 255 + (1 - value / 255) * hot) * level;
	return [channel(rgb[0]), channel(rgb[1]), channel(rgb[2])];
}

/** How far a light's glow reaches for how lit it is, and how strong it is. */
const haloAlpha = (lit: number) => Math.min(0.12 + lit * 0.26, 0.45);
/** In the air, so over the holes behind it too: any wider or stronger and an empty hole looks like one with a voltage. */
const LED_HALO = { from: 6 * MM, more: 7 * MM };
/** On the board and under its holes, which it leaves dark: this one can be strong. */
const FLOOR_HALO = { from: 9 * MM, more: 12 * MM, alpha: 0.42 };
/** A board's own light is a millimetre or two across: a halo the size of an LED's would cover the headers by it. */
const BOARD_HALO = { from: 2.5 * MM, more: 3.5 * MM };

/** A crack over the top of a burnt lens: a thin line a little off its surface. */
function crack(top: Vec3, radius: number): Piece {
	const r = radius + 0.15 * MM;
	// Along a great arc over the dome, stepping from side to side.
	const steps: ReadonlyArray<readonly [number, number]> = [
		[-55, -0.3],
		[-25, 0.25],
		[0, -0.1],
		[25, 0.3],
		[55, -0.2]
	];
	const path = steps.map(([degrees, aside]): Vec3 => {
		const a = (degrees * Math.PI) / 180;
		return [top[0] + r * Math.sin(a), top[1] + r * Math.cos(a) * Math.cos(aside), top[2] + r * Math.cos(a) * Math.sin(aside)];
	});
	return {
		shape: 'tube',
		geometry: { path, radius: 0.15 * MM, sides: 4 },
		at: { position: [0, 0, 0] },
		material: 'mark',
		colour: CRACK
	};
}

/** The run at one instant, as what the 3D board changes to show it. */
export function liveLook({ schematic, breadboard, scene, holeNet }: LiveSource, live: LiveBoard): LiveLook {
	const look: LiveLook = { pieces: new Map(), holes: new Map(), glows: [], extras: [], lit: new Map() };

	if (live.showVoltage) {
		const boards = new Set(breadboard.boards.map((board) => board.id));
		for (const set of scene.holes) {
			// A board's holes, as on the flat board: a socket is not tinted.
			if (!boards.has(set.holder)) continue;
			for (const key of set.keys) {
				const net = holeNet.get(key);
				if (net === undefined || live.floating.has(net)) continue;
				const volts = live.netVoltage.get(net);
				if (volts !== undefined) look.holes.set(key, voltageColour(volts, live.voltageRange));
			}
		}
	}

	const instances = new Map(schematic.instances.map((i) => [i.id, i] as const));
	const change = (item: string, index: number, piece: Piece) => {
		let changed = look.pieces.get(item);
		if (!changed) look.pieces.set(item, (changed = new Map()));
		changed.set(index, piece);
	};

	for (const item of scene.items) {
		const instance = instances.get(item.id);
		if (!instance) continue;

		if (item.kind === 'part' && instance.kind === 'pushbutton') {
			if (!live.pressed.has(instance.id)) continue;
			item.pieces.forEach((piece, i) => {
				if (piece.role !== 'cap') return;
				const [x, y, z] = piece.at.position;
				change(item.id, i, { ...piece, at: { ...piece.at, position: [x, y - CAP_TRAVEL, z] } });
			});
			continue;
		}

		if (item.kind === 'part' && instance.kind === 'led') {
			const dome = item.pieces.find((piece) => piece.role === 'lens' && piece.shape === 'sphere');
			const burn = live.burnouts.get(instance.id);
			if (burn && live.time >= burn.time) {
				// The failure is a fact about the circuit, not a lighting effect: shown whatever the light toggle says.
				item.pieces.forEach((piece, i) => {
					if (piece.role === 'lens') change(item.id, i, { ...piece, colour: CHAR });
				});
				if (dome?.shape === 'sphere') look.extras.push(crack(dome.at.position, dome.geometry.radius));
				look.lit.set(instance.name, 0);
				continue;
			}
			const lit = live.showLight ? lightLevel(live.instanceCurrent.get(instance.id) ?? 0) : 0;
			look.lit.set(instance.name, lit);
			if (lit === 0) continue;
			const { rgb } = ledColour(instance.params.colour);
			const emissive = emissiveOf(rgb, lit);
			item.pieces.forEach((piece, i) => {
				if (piece.role === 'lens') change(item.id, i, { ...piece, emissive });
			});
			if (!dome) continue;
			const [x, y, z] = dome.at.position;
			const level = Math.min(lit, 1);
			look.glows.push({ at: [x, y, z], radius: LED_HALO.from + LED_HALO.more * level, rgb, alpha: haloAlpha(lit), flat: false });
			look.glows.push({
				at: [x, surfaceHeight(breadboard, { x, y: z }) + 2 * SKIN, z],
				radius: FLOOR_HALO.from + FLOOR_HALO.more * level,
				rgb,
				alpha: FLOOR_HALO.alpha * level,
				flat: true
			});
			continue;
		}

		const lights = item.kind === 'holder' ? chipOf(instance.kind)?.board?.lights : undefined;
		if (!lights) continue;
		item.pieces.forEach((piece, i) => {
			if (piece.role !== 'lens' || !piece.light) return;
			const light = lights.find((l) => l.name === piece.light);
			if (!light) return;
			const current = live.segmentCurrent.get(`${instance.id}:${light.name}`) ?? 0;
			const lit = live.showLight ? lightLevel(current) : 0;
			look.lit.set(`${instance.name}.${light.name}`, lit);
			if (lit === 0) return;
			const { rgb } = ledColour(light.colour);
			change(item.id, i, { ...piece, emissive: emissiveOf(rgb, lit) });
			const [x, y, z] = piece.at.position;
			const up = piece.shape === 'box' ? piece.geometry.size[1] / 2 : 0;
			look.glows.push({
				at: [x, y + up, z],
				radius: BOARD_HALO.from + BOARD_HALO.more * Math.min(lit, 1),
				rgb,
				alpha: haloAlpha(lit),
				flat: false
			});
		});
	}
	return look;
}

/** An item's pieces as the run has them: what a check reads. */
export function livePieces(look: LiveLook, item: { id: string; pieces: readonly Piece[] }): Piece[] {
	const changed = look.pieces.get(item.id);
	return changed ? item.pieces.map((piece, i) => changed.get(i) ?? piece) : [...item.pieces];
}

/** How many triangles the run adds to a frame: two a glow, the cracks, and each lit lens a second time, for its light. */
export function liveTriangles(look: LiveLook): number {
	let count = 2 * look.glows.length;
	for (const piece of look.extras) count += pieceTriangles(piece);
	for (const changed of look.pieces.values()) for (const piece of changed.values()) if (piece.emissive) count += pieceTriangles(piece);
	return count;
}
