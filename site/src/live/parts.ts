/** Every part there is to place, as the app draws it, in rows that go by. */

import { Painter } from '$lib/canvas/painter';
import { Viewport } from '$lib/canvas/viewport';
import { drawSchematic, readTheme } from '$lib/schematic/draw';
import { BUILT_IN } from '$lib/parts/library';
import { defaultParams, type Instance, type Schematic } from '$lib/schematic/model';
import { instanceBounds } from '$lib/schematic/scene';
import { NO_COLOURS, NOTHING } from './moving';

const GAP = 46;
const HEIGHT = 190;

export const PARTS = BUILT_IN.length;

/** One row of the parts, side by side on one line. Each stands alone, with no name: there is no circuit here. */
function row(kinds: readonly string[]): { schematic: Schematic; width: number } {
	const instances: Instance[] = [];
	let x = 0;
	for (const [i, kind] of kinds.entries()) {
		const instance: Instance = { id: `s${i}`, kind, name: '', x: 0, y: 0, rotation: 0, params: defaultParams(kind) };
		const box = instanceBounds(instance);
		instance.x = x - box.x;
		instance.y = HEIGHT / 2 - box.y - box.h / 2;
		x += box.w + GAP;
		instances.push(instance);
	}
	return { schematic: { instances, wires: [] }, width: x };
}

export function drawParts(host: HTMLElement, rows: number): void {
	const theme = readTheme(host);
	// What is taller than a row would be cut by it. The Uno has a section of its own.
	const fits = BUILT_IN.filter(({ kind }) => {
		const { h } = instanceBounds({ id: 's', kind, name: '', x: 0, y: 0, rotation: 0, params: defaultParams(kind) });
		return h <= HEIGHT;
	});
	for (let i = 0; i < rows; i++) {
		const { schematic, width } = row(fits.filter((_, k) => k % rows === i).map((part) => part.kind));
		const canvas = document.createElement('canvas');
		const scale = host.clientHeight / rows / HEIGHT;
		// One picture for the whole row, moved by the compositor: no frame of it is drawn again.
		const ratio = Math.min(window.devicePixelRatio || 1, 1.5, 8000 / (width * scale));
		canvas.width = Math.round(width * scale * ratio);
		canvas.height = Math.round(HEIGHT * scale * ratio);
		canvas.style.cssText = `width:${width * scale}px;height:${HEIGHT * scale}px`;
		const viewport = new Viewport();
		viewport.restore({ x: 0, y: 0, scale });
		const painter = new Painter(canvas.getContext('2d')!, viewport);
		painter.begin(ratio);
		drawSchematic(
			painter,
			{
				schematic,
				theme,
				selection: NOTHING,
				hoverNet: null,
				netOfPoint: NO_NETS,
				probeColours: NO_COLOURS,
				switchStates: SHUT,
				junctions: []
			},
			{ x: 0, y: 0, w: width, h: HEIGHT }
		);
		host.append(canvas);
	}
}

const NO_NETS: ReadonlyMap<string, number> = new Map();
const SHUT: ReadonlyMap<string, boolean> = new Map();
