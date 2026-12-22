/**
 * A breadboard as the 3D view draws it: every board, every part that holds
 * sockets, every placed part and every jumper as pieces, and the holes of
 * each holder.
 *
 * A pure function of the document and the table the flat view lays out, so a
 * hole is at the same table point in both views and a test reads the scene
 * without a GPU.
 */

import type { Rect } from '../../canvas/geometry';
import type { Schematic } from '../../schematic/model';
import { footprintOf } from '../footprints';
import type { Breadboard } from '../lower';
import type { Table } from '../table';
import { boardHoles, boardPieces } from './models/board';
import { holderHoles, holderPieces } from './models/holder';
import { jumperPieces } from './models/jumper';
import { partPieces, type LegPoint } from './models/parts';
import { pieceTriangles, type HoleSet, type Piece, type SceneItem } from './pieces';
import { MM, endScenePoint, surfaceHeight } from './space';

export interface BoardScene {
	items: SceneItem[];
	holes: HoleSet[];
	/** What it all stands on: a flat face, lit in its middle and gone at its edge. Null with nothing on it. */
	table: Piece | null;
	/** What a fit takes in: the table's bounds. */
	bounds: Rect | null;
}

export interface BoardSceneSource {
	schematic: Schematic;
	breadboard: Breadboard;
	table: Table;
}

/** How far the light on the table reaches past what is on it. */
const TABLE_MARGIN = 160 * MM;

function tablePiece(bounds: Rect): Piece {
	const size = Math.max(bounds.w, bounds.h * 1.25) + 2 * TABLE_MARGIN;
	return {
		shape: 'quad',
		geometry: { width: size, depth: size },
		at: { position: [bounds.x + bounds.w / 2, 0, bounds.y + bounds.h / 2] },
		material: 'table',
		colour: '#2b323d'
	};
}

export function boardScene({ schematic, breadboard, table }: BoardSceneSource): BoardScene {
	const items: SceneItem[] = [];
	const holes: HoleSet[] = [];
	const instances = new Map(schematic.instances.map((i) => [i.id, i] as const));
	const ground = (x: number, z: number) => surfaceHeight(breadboard, { x, y: z });

	for (const board of breadboard.boards) {
		items.push({ id: board.id, kind: 'board', pieces: boardPieces(board) });
		holes.push(boardHoles(board));
	}
	for (const [id, at] of table.holders) {
		const instance = instances.get(id);
		if (!instance) continue;
		items.push({ id, kind: 'holder', pieces: holderPieces(instance, at) });
		holes.push(holderHoles(instance, at));
	}
	breadboard.jumpers.forEach((jumper, index) => {
		const from = endScenePoint(table, breadboard, jumper.from);
		const to = endScenePoint(table, breadboard, jumper.to);
		if (from && to) items.push({ id: jumper.id, kind: 'jumper', pieces: jumperPieces(jumper, from, to, index) });
	});
	for (const placement of breadboard.placements) {
		const instance = instances.get(placement.part);
		const footprint = instance && footprintOf(instance.kind);
		if (!instance || !footprint) continue;
		const legs: LegPoint[] = [];
		for (const leg of footprint.legs) {
			const end = placement.legs[leg.name];
			const at = end && endScenePoint(table, breadboard, end);
			if (at) legs.push({ name: leg.name, at, plugged: 'on' in end });
		}
		// A leg in a hole that is not on the table: the part is not drawn, as on the flat board.
		if (legs.length !== footprint.legs.length) continue;
		const pieces = partPieces(instance, legs, { body: table.batteries.get(instance.id), ground });
		if (pieces.length > 0) items.push({ id: instance.id, kind: 'part', pieces });
	}
	return { items, holes, table: table.bounds && tablePiece(table.bounds), bounds: table.bounds };
}

/** How many triangles the scene is drawn with: its pieces, the table, and two for each hole. */
export function sceneTriangles(scene: BoardScene): number {
	let count = scene.table ? pieceTriangles(scene.table) : 0;
	for (const item of scene.items) for (const piece of item.pieces) count += pieceTriangles(piece);
	for (const set of scene.holes) count += 2 * set.points.length;
	return count;
}
