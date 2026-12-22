/**
 * A circuit built on a breadboard, and how it becomes the flat schematic the
 * compiler already takes.
 *
 * The parts are the drawing's own instances; the breadboard only adds where
 * their legs are. Lowering is the way blocks are unfolded (`blocks.ts`):
 *
 * 1. Each hole is a point, from its place on the board. Each board is lowered
 *    to a region of its own, not to where it is drawn, so two boards drawn
 *    over each other share no hole.
 * 2. Each strip ties its holes together, and each jumper ties its two ends.
 * 3. Each part is copied to a place of its own far off the board, and each
 *    leg in a hole ties the pin it is to that hole. Two legs on one pin tie
 *    both holes to it, which is how a push button's pairs join their strips.
 * 4. A board's sockets, as on the Uno, are its pins where they are parked, so
 *    a jumper into one ties straight to the pin, and the board's own `joined`
 *    does the rest.
 *
 * The connectivity pass then sees one schematic with no wires, and everything
 * after it — names, the netlist, warnings — works as it does on a drawing.
 */

import { later } from '../i18n';
import { defaultParams, definitionFor, pinPosition, pointKey } from '../schematic/model';
import type { Instance, Point, Rotation, Schematic } from '../schematic/model';
import { compileSchematic, type CompileResult } from '../schematic/netlist';
import type { Connectivity } from '../schematic/nets';
import type { Tie } from '../schematic/blocks';
import { DEFAULT_FAMILY } from '../schematic/logic';
import { HOLES, STRIPS, holePoint, parseHole, type Board } from './board';
import { footprintOf, socketPrint, socketsOf } from './footprints';

/** Where one leg's end is: in a hole on a board or a socket of the Uno, or in the air beside the board. */
export type LegEnd = { on: string; hole: string } | { x: number; y: number };

/** Where a part's legs are. */
export interface Placement {
	/** The instance, by id. */
	part: string;
	/** Every leg's end, by leg name; a rigid part's too, so nothing has to work out a footprint. */
	legs: Record<string, LegEnd>;
	/** For drawing a rigid part, a quarter turn at a time. */
	rotation: Rotation;
}

export type JumperColour = 'red' | 'black' | 'blue' | 'green' | 'yellow' | 'orange' | 'white';

export interface Jumper {
	id: string;
	from: LegEnd;
	to: LegEnd;
	colour: JumperColour;
	/** Corners a person put in it, for drawing only. */
	bends?: Point[];
}

export interface Breadboard {
	boards: Board[];
	placements: Placement[];
	jumpers: Jumper[];
}

export interface Lowered {
	/** Every instance, parked, plus the ground a board with no reference needs. No wires. */
	schematic: Schematic;
	/** Strips, jumpers and legs, as pairs of points that are one conductor. */
	ties: Tie[];
	/** Every hole and socket, by `holeKey`, and the point it is lowered to: not where it is drawn. */
	holes: Map<string, Point>;
	/** The battery whose minus is the 0 V reference, when the lowering had to choose one. */
	reference: string | null;
}

/** A hole is only unique on its holder, so it is known by both: `bb1:c12`, `u1:D13`. */
export function holeKey(holder: string, hole: string): string {
	return `${holder}:${hole}`;
}

/**
 * Where the parts and the boards are lowered to: away from where blocks park
 * their insides (at plus ten million), parts and boards on lines of their own,
 * and far enough from each other that no two of them can share a point.
 */
const PARK = -1e7;
const SPAN = 1e6;

/** The id of the ground symbol the lowering adds; never in a document. */
export const LOWERED_GROUND = 'breadboard/ground';

/** Does this part hold the drawing's 0 V, as a ground symbol, a supply terminal or an Uno's GND does? */
function isReference(instance: Instance): boolean {
	if (instance.kind === 'ground' || instance.kind === 'supply') return true;
	return definitionFor(instance).pins.some((pin) => pin.reference);
}

/** A breadboard and the instances on it, as the flat schematic the compiler takes. */
export function lowerBreadboard(schematic: Schematic, breadboard: Breadboard): Lowered {
	const holes = new Map<string, Point>();
	const ties: Tie[] = [];

	breadboard.boards.forEach((board, index) => {
		const origin: Board = { ...board, x: PARK - SPAN * index, y: PARK };
		for (const name of HOLES) holes.set(holeKey(board.id, name), holePoint(origin, name)!);
		for (const strip of STRIPS) {
			for (let i = 1; i < strip.holes.length; i++) {
				ties.push([
					holes.get(holeKey(board.id, strip.holes[i - 1]))!,
					holes.get(holeKey(board.id, strip.holes[i]))!
				]);
			}
		}
	});

	const instances: Instance[] = [];
	const parked = new Map<string, Instance>();
	for (const instance of schematic.instances) {
		const copy: Instance = { ...instance, x: PARK - SPAN * instances.length, y: -PARK };
		instances.push(copy);
		parked.set(copy.id, copy);
		for (const socket of socketsOf(copy)) {
			const pin = definitionFor(copy).pins.find((p) => p.name === socket)!;
			holes.set(holeKey(copy.id, socket), pinPosition(copy, pin));
		}
	}

	const pointOf = (end: LegEnd): Point | undefined =>
		'on' in end ? holes.get(holeKey(end.on, end.hole)) : undefined;

	for (const jumper of breadboard.jumpers) {
		const from = pointOf(jumper.from);
		const to = pointOf(jumper.to);
		if (from && to) ties.push([from, to]);
	}

	for (const placement of breadboard.placements) {
		const part = parked.get(placement.part);
		const footprint = part && footprintOf(part.kind);
		if (!part || !footprint) continue;
		const pins = definitionFor(part).pins;
		for (const leg of footprint.legs) {
			const end = placement.legs[leg.name];
			const hole = end && pointOf(end);
			const pin = pins.find((p) => p.name === leg.pin);
			if (hole && pin) ties.push([pinPosition(part, pin), hole]);
		}
	}

	// A schematic is refused without a reference, and a bench has none: 0 V
	// is wherever the black probe goes. An Uno's GND already is one. Without
	// one, the first battery placed has its minus made 0 V, by a ground symbol
	// that exists only here, so the same battery on a schematic still needs
	// a ground drawn. One whose loop never reaches it floats, and is refused
	// as on the schematic.
	let reference: string | null = null;
	if (!instances.some(isReference)) {
		const battery = breadboard.placements
			.map((placement) => parked.get(placement.part))
			.find((part) => part?.kind === 'battery');
		if (battery) {
			const ground: Instance = {
				id: LOWERED_GROUND,
				kind: 'ground',
				name: 'GND',
				x: PARK - SPAN * instances.length,
				y: -PARK,
				rotation: 0,
				params: defaultParams('ground')
			};
			const minus = definitionFor(battery).pins.find((p) => p.name === 'minus')!;
			ties.push([pinPosition(ground, definitionFor(ground).pins[0]), pinPosition(battery, minus)]);
			instances.push(ground);
			reference = battery.id;
		}
	}

	return { schematic: { ...schematic, instances, wires: [] }, ties, holes, reference };
}

/** Every hole and socket, by `holeKey`, to the net it is on: what maps a result keyed by net onto the board. */
export function holeNet(lowered: Lowered, connectivity: Connectivity): Map<string, number> {
	const nets = new Map<string, number>();
	for (const [key, point] of lowered.holes) {
		const net = connectivity.netOfPoint.get(pointKey(point.x, point.y));
		if (net !== undefined) nets.set(key, net);
	}
	return nets;
}

export interface CompiledBreadboard {
	lowered: Lowered;
	compiled: CompileResult;
	/** See `holeNet`. */
	holeNet: Map<string, number>;
}

/** Lower a breadboard and compile it, as `compileSchematic` does a drawing. */
export function compileBreadboard(
	schematic: Schematic,
	breadboard: Breadboard,
	temperature?: number,
	seed?: number,
	family = DEFAULT_FAMILY
): CompiledBreadboard {
	const lowered = lowerBreadboard(schematic, breadboard);
	const compiled = compileSchematic(lowered.schematic, temperature, seed, family, lowered.ties);
	return { lowered, compiled, holeNet: holeNet(lowered, compiled.connectivity) };
}

/**
 * Why an end cannot go into a hole, or null when it can: a hole that is not
 * there, or one that already has something in it. One leg or jumper end per
 * hole, as on the bench; a socket is one hole however it is printed, so two
 * jumpers into two sockets printed `GND` are two holes.
 */
export function plugRefusal(
	schematic: Schematic,
	breadboard: Breadboard,
	end: { on: string; hole: string }
): string | null {
	const holder = schematic.instances.find((i) => i.id === end.on);
	const shown = holder ? socketPrint(holder, end.hole) : end.hole;
	const exists = holder
		? socketsOf(holder).includes(end.hole)
		: breadboard.boards.some((board) => board.id === end.on) && parseHole(end.hole) !== null;
	if (!exists) return later('There is no hole {hole}.', { hole: shown });
	const same = (other: LegEnd) => 'on' in other && other.on === end.on && other.hole === end.hole;
	for (const placement of breadboard.placements) {
		if (!Object.values(placement.legs).some(same)) continue;
		const part = schematic.instances.find((i) => i.id === placement.part);
		return part
			? later("{hole} already has {part}'s leg in it.", { hole: shown, part: part.name })
			: later('{hole} already has a leg in it.', { hole: shown });
	}
	if (breadboard.jumpers.some((jumper) => same(jumper.from) || same(jumper.to))) {
		return later('{hole} already has a jumper in it.', { hole: shown });
	}
	return null;
}
