/**
 * Where the clusters of the drawing go, read off the page.
 *
 * The page is laid out by its stylesheet, with an empty box where each cluster
 * belongs. The drawing is then put into the boxes, on its own grid, and the
 * wires between them take the gaps between sections, clear of the text.
 */

import type { Point } from '$lib/schematic/model';
import { EXITS, RIGS, type Placement, type RigName } from './circuit';

const GRID = 10;

export interface PageLayout {
	place: Placement;
	/** Pixels to a drawing unit. */
	scale: number;
	size: { width: number; height: number };
}

const onGrid = (value: number) => Math.round(value / GRID) * GRID;

export function readLayout(sheet: HTMLElement): PageLayout {
	const box = sheet.getBoundingClientRect();
	const scale = parseFloat(getComputedStyle(sheet).getPropertyValue('--unit')) || 1;
	const units = (element: Element) => {
		const at = element.getBoundingClientRect();
		return {
			left: (at.left - box.left) / scale,
			top: (at.top - box.top) / scale,
			bottom: (at.bottom - box.top) / scale
		};
	};
	const at = {} as Record<RigName, Point>;
	for (const rig of Object.keys(RIGS) as RigName[]) {
		const element = sheet.querySelector(`[data-rig="${rig}"]`)!;
		const { left, top } = units(element);
		at[rig] = { x: onGrid(left), y: onGrid(top) };
	}
	/** A lane: the line across the page where a section says a wire may cross it. The stylesheet picks which. */
	const lane = (name: string): Point | null => {
		const element = [...sheet.querySelectorAll(`[data-lane="${name}"]`)].find((e) => e.getClientRects().length > 0);
		if (!element) return null;
		const { left, top } = units(element);
		return { x: onGrid(left), y: onGrid(top) };
	};
	const from = (rig: RigName, exit: Point) => at[rig].x + exit.x;
	const count = lane('count')!;
	const uno = lane('uno')!;
	const down = lane('down')!;
	const lamp = lane('lamp')!;
	/** On a narrow page the text is under the counter, so the wire goes round it, by the gutter. */
	const round = lane('round');
	return {
		scale,
		size: { width: box.width, height: box.height },
		place: {
			at,
			lanes: {
				toCount: [
					{ x: from('ring', EXITS.ring), y: count.y },
					{ x: from('count', EXITS.countIn), y: count.y }
				],
				toUno: [
					...(round
						? [{ x: from('count', EXITS.countOut), y: round.y }, round, { x: round.x, y: uno.y }]
						: [{ x: from('count', EXITS.countOut), y: uno.y }]),
					{ x: from('uno', EXITS.unoIn), y: uno.y }
				],
				toLamp: [
					{ x: from('uno', EXITS.unoOut), y: down.y },
					{ x: down.x, y: down.y },
					{ x: down.x, y: lamp.y },
					{ x: from('lamp', EXITS.lampIn), y: lamp.y }
				]
			}
		}
	};
}
