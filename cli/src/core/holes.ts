/**
 * Holes by name, and the ways a part can sit in them: the app's geometry, asked
 * by name instead of by pointer.
 */

import {
	COLUMNS,
	holeAtOffset,
	holeOffset,
	parseHole,
	PITCH,
	ROWS,
	stripOf,
	STRIPS,
	terminalName
} from '$lib/breadboard/board';
import { turnStep } from '$lib/breadboard/edit';
import { FOOTPRINTS, footprintOf, type Footprint } from '$lib/breadboard/footprints';
import { holderShape } from '$lib/breadboard/modules';
import { BUILT_IN } from '$lib/parts/library';
import type { Point, Rotation } from '$lib/schematic/model';
import type { Fault } from './faults';

/** Which hole each leg is in, by leg name. */
export type Holes = Record<string, string>;

export interface Way {
	holes: Holes;
	rotation: Rotation;
}

/** In pitches, from the board's top-left hole. */
export interface Rect {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

const HOLES_ARE = 'Holes are a1 to j63, and on the rails top+1 to top+50, top-, bottom+ and bottom-.';
const ANCHORS = ROWS.flatMap((row) => Array.from({ length: COLUMNS }, (_, i) => terminalName(row, i + 1)));

export function readHole(text: string, at: string, faults: Fault[]): string | null {
	const name = text.replace(/\s+/g, '').toLowerCase();
	if (parseHole(name)) return name;
	const turned = /^(\d+)([a-j])$/.exec(name);
	const near = turned && `${turned[2]}${turned[1]}`;
	faults.push({
		code: 'unknown_hole',
		at,
		message: `There is no hole ${text.slice(0, 40)}. ${HOLES_ARE}`,
		...(near && parseHole(near) ? { did_you_mean: near } : {})
	});
	return null;
}

export function spotOf(hole: string): Point {
	const { x, y } = holeOffset(hole)!;
	return { x: x / PITCH, y: y / PITCH };
}

const apart = (a: string, b: string): number => {
	const [p, q] = [spotOf(a), spotOf(b)];
	return Math.hypot(p.x - q.x, p.y - q.y);
};

/** The strips a column to each side of a hole's. A rail has none. */
export function besides(hole: string): string[] {
	const place = parseHole(hole)!;
	if (place.kind === 'rail') return [];
	return [place.column - 1, place.column + 1]
		.filter((column) => column >= 1 && column <= COLUMNS)
		.map((column) => stripOf(terminalName(place.row, column))!);
}

/** The holes a part's body is over. One whose legs are in a line and do not bend is wider than the line. */
export function bodyOf(footprint: Footprint, holes: readonly string[]): Rect {
	const spots = holes.map(spotOf);
	const wide = footprint.shape.kind === 'rigid' && spots.every((p) => p.y === spots[0].y) ? 1 : 0;
	return {
		left: Math.min(...spots.map((p) => p.x)),
		right: Math.max(...spots.map((p) => p.x)),
		top: Math.min(...spots.map((p) => p.y)) - wide,
		bottom: Math.max(...spots.map((p) => p.y)) + wide
	};
}

/** Every way a part can sit with the legs in `given` where they are. With none, only the ways it is usually put. */
export function waysToSit(footprint: Footprint, given: Holes): Way[] {
	const { legs, shape } = footprint;
	const held = Object.entries(given);
	const matches = (holes: Holes) => held.every(([leg, hole]) => holes[leg] === hole);
	const found: Way[] = [];

	if (shape.kind === 'rigid') {
		for (const rotation of held.length > 0 ? ([0, 90, 180, 270] as const) : ([0] as const)) {
			for (const anchor of ANCHORS) {
				const holes: Holes = {};
				legs.forEach((leg, i) => {
					const hole = stepFrom(anchor, turnStep(shape.at[i], rotation));
					if (hole) holes[leg.name] = hole;
				});
				if (Object.keys(holes).length === legs.length && matches(holes)) found.push({ holes, rotation });
			}
		}
		return found;
	}

	const [a, b] = legs.map((leg) => leg.name);
	const reaches = (from: string, to: string) => {
		const span = apart(from, to);
		return span >= shape.minSpan - 1e-9 && span <= shape.maxSpan + 1e-9;
	};
	if (given[a] && given[b]) return reaches(given[a], given[b]) ? [{ holes: { ...given }, rotation: 0 }] : [];
	if (held.length > 0) {
		const [[leg, hole]] = held;
		const free = leg === a ? b : a;
		return STRIPS.flatMap((strip) => strip.holes)
			.filter((other) => other !== hole && reaches(hole, other))
			.map((other) => ({ holes: { ...given, [free]: other }, rotation: 0 }));
	}
	// Lying along the columns, either way round.
	for (const row of ROWS) {
		for (let column = 1; column <= COLUMNS; column++) {
			for (let span = Math.ceil(shape.minSpan); span <= shape.maxSpan && column + span <= COLUMNS; span++) {
				const [left, right] = [terminalName(row, column), terminalName(row, column + span)];
				found.push({ holes: { [a]: left, [b]: right }, rotation: 0 }, { holes: { [a]: right, [b]: left }, rotation: 0 });
			}
		}
	}
	return found;
}

const stepFrom = (hole: string, step: { col: number; row: number }): string | null => {
	const from = holeOffset(hole)!;
	return holeAtOffset({ x: from.x + step.col * PITCH, y: from.y + step.row * PITCH });
};

/** The types that go on a breadboard, the ones with sockets beside it included. */
export const ON_BOARD: readonly string[] = [
	...Object.keys(FOOTPRINTS),
	...BUILT_IN.map(({ kind }) => kind).filter((kind) => holderShape(kind))
];

/** How a type goes on a breadboard, in words. */
export function sitting(kind: string): string {
	const footprint = footprintOf(kind);
	if (!footprint) {
		return ON_BOARD.includes(kind)
			? 'Beside the board. Jumpers go in its sockets, which have the names of its pins: "U1.D13".'
			: 'Does not go on a breadboard.';
	}
	const { legs, shape } = footprint;
	const names = legs.map(({ name, pin }) => (name === pin ? name : `${name} (pin ${pin})`)).join(', ');
	if (shape.kind === 'rigid') return `Legs ${names}. They do not bend. ${example(footprint, 'e10')}`;
	const reach = Number.isFinite(shape.maxSpan) ? `${shape.minSpan} to ${shape.maxSpan} holes apart` : 'any distance apart';
	return `Legs ${names}, ${reach}.`;
}

const FREE = 'Give one leg only, and the rest are found.';

/** Where the other legs of a part that do not bend are, with the first in `hole`. */
function example({ legs, shape }: Footprint, hole: string | undefined): string {
	if (hole === undefined) return FREE;
	const steps = shape.kind === 'rigid' ? shape.at : [];
	const rest = legs.slice(1).map((leg, i) => ({ leg: leg.name, hole: stepFrom(hole, steps[i + 1]) }));
	if (rest.some((other) => !other.hole)) return FREE;
	return `With ${legs[0].name} in ${hole}: ${rest.map((other) => `${other.leg} in ${other.hole}`).join(', ')}.`;
}

/** Why these holes do not fit a part, and what would. */
export function misfit(name: string, footprint: Footprint, holes: Holes): string {
	const { legs, shape } = footprint;
	const first = holes[legs[0].name];
	if (shape.kind === 'flexible') {
		const second = holes[legs[1].name];
		const span = Math.round(apart(first, second) * 10) / 10;
		return `The legs of ${name} reach ${shape.minSpan} to ${shape.maxSpan} holes apart. ${first} and ${second} are ${span} apart.`;
	}
	return `The legs of ${name} do not bend, and do not fit there. ${example(footprint, first)}`;
}
