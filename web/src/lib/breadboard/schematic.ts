/**
 * A schematic drawn from a breadboard: stage 2 of the breadboard design.
 *
 * The board's connectivity is already a netlist; this draws it. The parts are
 * the document's own instances, copied with a schematic place of their own;
 * what is added is the drawing's: wires, net labels and ground symbols. It is
 * made again, whole, from the board every time, and stored nowhere, so it can
 * never disagree with the board it was drawn from.
 *
 * The layout is for the small circuits a board holds, and it is the one a
 * person draws by hand:
 *
 * - The Uno and any battery stand on the left. Every connection to the Uno is
 *   a net label on its header pin, named after the pin (`D13`, `A0`), and the
 *   same label where the circuit meets it. A supply net is a label on each pin
 *   (`5V`, `9V`), never a wire, and never a supply symbol: the Uno or the
 *   battery already holds that net, and a supply symbol would be a second
 *   source across it. Ground is a ground symbol under each pin on it.
 * - The rest is drawn in rows, left to right in the order of signal flow. A
 *   row runs along one horizontal line. A part between two signal nets sits on
 *   the line; a part from a signal net to a supply stands on the line, the
 *   supply above it, and one to ground hangs below it. A net that the line
 *   cannot reach without crossing something, a second branch or a loop back,
 *   is joined by name instead: a label on each end.
 *
 * Rows and parts are taken in the order they are on the board, left to right,
 * so the drawing reads in the order the board was built. Every wire is
 * straight and drawn on purpose; none is routed, so none can pass through a
 * part.
 *
 * Whatever this draws is checked against the board (`generatedMismatch`): the
 * same pins on the same nets, and the same pins on 0 V. A drawing that fails is
 * a bug in this file, and is not shown.
 */

import { chipOf, defaultParams, definitionFor, LABEL_TAG, pinPosition, rotatePoint, transformPoint } from '../schematic/model';
import type { Instance, PinDef, Point, Rotation, Schematic, Wire } from '../schematic/model';
import { buildConnectivity, pinKey, type Connectivity } from '../schematic/nets';
import { instanceBounds } from '../schematic/scene';
import { netNameOf } from '../schematic/model';
import { lowerBreadboard, type Breadboard, type LegEnd } from './lower';
import { moduleOf } from './modules';
import { endPoint, layTable } from './table';

/** What the drawing adds is known by this prefix: never an id a document gives a part. */
export const GENERATED = 'generated-';

/** From a pin on the line to the line, for a part that stands on it or hangs from it. */
const STUB = 20;
/** One standing or hanging part, with its name and value printed to its right. */
const SLOT = 100;
/** The space a label pointing back along the line takes. */
const LABEL_RUN = 50;
/** Between rows, past what each one reaches. */
const ROW_GAP = 40;
/** Between the parts on the left and the first row. */
const COLUMN_GAP = 90;
/** Room for a horizontal part's name and value, printed above and below it. */
const PRINT = 22;
/** Between two labels stepped down from the Uno's headers. */
const STEP_GAP = 6;

type Direction = 'up' | 'down' | 'left' | 'right';

/** Up to the next 0.1 in, the pitch the Uno's pins are on, so every pin lands on the grid. */
const onLattice = (value: number) => Math.ceil(value / 20) * 20;

const ROTATION_OF: Readonly<Record<Direction, Rotation>> = { right: 0, down: 90, left: 180, up: 270 };

/** How a part goes into a row. */
type Shape =
	/** On the line, a signal net on each side; `right` may be a supply or nothing, which ends the row. */
	| { kind: 'across'; left: PinDef; right: PinDef }
	/** Standing on the line (its other end on a supply) or hanging from it (on ground). */
	| { kind: 'upright'; signal: PinDef; other: PinDef; standing: boolean }
	/** A potentiometer beside the line, its wiper on it, its ends on supplies. */
	| { kind: 'side'; wiper: PinDef }
	/** Touching no signal net: on its own, a label on every pin. */
	| { kind: 'solo' };

type Item =
	| { kind: 'start'; net: number }
	| { kind: 'tap'; net: number }
	| { kind: 'slot'; net: number; standing?: Instance; hanging?: Instance }
	| { kind: 'side'; net: number; part: Instance }
	| { kind: 'across'; part: Instance; left: PinDef; right: PinDef; leftNet: number; rightNet: number | null }
	| { kind: 'end'; net: number }
	| { kind: 'solo'; part: Instance };

/** The board's connectivity: the lowered board, with no compile. */
export function boardConnectivity(schematic: Schematic, breadboard: Breadboard): Connectivity {
	const lowered = lowerBreadboard(schematic, breadboard);
	return buildConnectivity(lowered.schematic, lowered.ties);
}

/** A board that powers itself, as the Uno does, and so stands on the left with labels on its headers. */
const isBoard = (instance: Instance) => Boolean(chipOf(instance.kind)?.board);

/**
 * The schematic of a breadboard: the document's instances placed, with the
 * wires, labels and ground symbols that join them. `connectivity` is the
 * board's (`boardConnectivity`), when it is already at hand.
 */
export function generateSchematic(
	schematic: Schematic,
	breadboard: Breadboard,
	connectivity: Connectivity = boardConnectivity(schematic, breadboard)
): Schematic {
	// Where each part is on the table, left to right, for the order of rows and
	// slots: by its holes, on a board or in the Uno's sockets alike.
	const table = layTable(schematic, breadboard);
	const across = new Map<string, number>();
	for (const placement of breadboard.placements) {
		let x = Infinity;
		for (const end of Object.values(placement.legs)) {
			const at = 'on' in end ? endPoint(table, end) : null;
			if (at) x = Math.min(x, at.x);
		}
		across.set(placement.part, x);
	}
	const plugged = new Set<string>();
	const mark = (end: LegEnd) => {
		if ('on' in end) plugged.add(pinKey(end.on, end.hole));
	};
	for (const placement of breadboard.placements) Object.values(placement.legs).forEach(mark);
	for (const jumper of breadboard.jumpers) [jumper.from, jumper.to].forEach(mark);
	return arrangeSchematic(schematic, connectivity, { across, plugged });
}

/** What is known of a circuit besides its connections, to draw it by. */
export interface Arrangement {
	/** Where each part is, left to right, by id. Parts not in it come after, in the document's order. */
	across?: ReadonlyMap<string, number>;
	/** Of a board's pins that are one copper, the ones in use, by `pinKey`: the label goes on one of these. */
	plugged?: ReadonlySet<string>;
	/** Names already given to nets, by index. Each is on the drawing as a label. */
	names?: ReadonlyMap<number, string>;
	/** Steady voltage sources that feed the circuit, by id: drawn on the left as a battery is. */
	supplies?: ReadonlySet<string>;
}

/**
 * A drawing of any circuit, from what its pins are joined to. `connectivity` is
 * by the ids of `schematic`'s own parts; where they stand in it means nothing.
 */
export function arrangeSchematic(
	schematic: Schematic,
	connectivity: Connectivity,
	{ across: boardX = new Map(), plugged = new Set(), names: given = new Map(), supplies: feeding = new Set() }: Arrangement = {}
): Schematic {
	const parts = schematic.instances;
	const order = new Map(parts.map((part, i) => [part.id, i]));
	const pinsOf = (part: Instance) => definitionFor(part).pins;
	const netOf = (part: Instance, pin: PinDef) => connectivity.netOfPin.get(pinKey(part.id, pin.name)) ?? -1;
	const isGround = (net: number) => connectivity.nets[net]?.isGround ?? false;
	const byBoard = (a: Instance, b: Instance) =>
		(boardX.get(a.id) ?? Infinity) - (boardX.get(b.id) ?? Infinity) || order.get(a.id)! - order.get(b.id)!;

	// Names. Those the document's own parts join by are never given to a net
	// here, or the drawing would join what the board keeps apart.
	const taken = new Set([...parts.map(netNameOf).filter((name): name is string => name !== null), ...given.values()]);
	const names = new Map(given);
	/** A name made up for a net: `N1`, `N2`, never one already taken. */
	let auto = 1;
	const madeUp = (): string => {
		let candidate = `N${auto++}`;
		while (taken.has(candidate)) candidate = `N${auto++}`;
		return candidate;
	};
	const name = (net: number, wanted: string, fallback: string) => {
		if (names.has(net) || isGround(net)) return;
		// Spaces taken out, as `netNameOf` reads a label: two names that differ
		// only in them would join two nets the board keeps apart.
		[wanted, fallback] = [wanted, fallback].map((text) => text.replace(/\s+/g, ''));
		const chosen = !taken.has(wanted) ? wanted : fallback;
		let unique = chosen;
		for (let n = 2; taken.has(unique); n++) unique = `${chosen}${n}`;
		// A label prints so many characters: a longer name is cut, and two cut
		// alike would read as one net. It takes a made-up name instead.
		if (unique.length > LABEL_TAG.chars) unique = madeUp();
		taken.add(unique);
		names.set(net, unique);
	};

	// Supplies: the nets a board's rails or a battery hold.
	const supplies = new Set<number>();
	const isCell = (part: Instance) => part.kind === 'battery' || feeding.has(part.id);
	const sources = parts.filter((part) => isBoard(part) || isCell(part));
	for (const source of sources) {
		const rails = chipOf(source.kind)?.power?.rails;
		for (const pin of pinsOf(source)) {
			const net = netOf(source, pin);
			if (net < 0 || isGround(net)) continue;
			const joined = chipOf(source.kind)?.joined?.find((list) => list.includes(pin.name));
			const rail = rails && Object.hasOwn(rails, joined?.[0] ?? pin.name);
			if (rails && !rail) continue;
			supplies.add(net);
			if (rails) name(net, joined?.[0] ?? pin.name, `${source.name}.${pin.name}`);
		}
	}
	for (const battery of sources.filter(isCell)) {
		const [plus, minus] = ['plus', 'minus'].map((n) => pinsOf(battery).find((p) => p.name === n)!);
		const volts = Number(battery.params.voltage ?? battery.params.value ?? 9);
		const grounded = isGround(netOf(battery, minus));
		name(netOf(battery, plus), grounded ? `${volts}V` : `${battery.name}+`, `${battery.name}+`);
		name(netOf(battery, minus), `${battery.name}-`, `${battery.name}-`);
	}
	const level = (net: number) => (isGround(net) ? 1 : supplies.has(net) ? -1 : 0);
	const signal = (net: number) => net >= 0 && level(net) === 0;

	// Which of a board's header pins to label: one of each run of pins that are
	// one copper (its three GND), the one with a jumper in it if any, and only
	// on a net that something else is on too.
	/** A pin's copper on its part: its joined run on a board, or the pin itself. */
	const copper = (part: Instance, pin: PinDef) => {
		const run = chipOf(part.kind)?.joined?.find((list) => list.includes(pin.name));
		return `${part.id}:${run?.[0] ?? pin.name}`;
	};
	const coppers = new Map<number, Set<string>>();
	for (const part of parts) {
		for (const pin of pinsOf(part)) {
			const net = netOf(part, pin);
			if (!coppers.has(net)) coppers.set(net, new Set());
			coppers.get(net)!.add(copper(part, pin));
		}
	}
	const headerPins = new Map<string, PinDef[]>();
	for (const board of parts.filter(isBoard)) {
		const runs = new Map<string, PinDef[]>();
		for (const pin of pinsOf(board)) {
			const key = copper(board, pin);
			if (!runs.has(key)) runs.set(key, []);
			runs.get(key)!.push(pin);
		}
		const labelled: PinDef[] = [];
		for (const run of runs.values()) {
			const net = netOf(board, run[0]);
			if ((coppers.get(net)?.size ?? 0) < 2) continue;
			labelled.push(run.find((pin) => plugged.has(pinKey(board.id, pin.name))) ?? run[0]);
		}
		headerPins.set(board.id, labelled);
		for (const pin of labelled) name(netOf(board, pin), pin.name, `${board.name}.${pin.name}`);
	}

	// Each part's shape in a row.
	const shapes = new Map<string, Shape>();
	const rest = parts.filter((part) => !sources.includes(part)).sort(byBoard);
	for (const part of rest) {
		const pins = pinsOf(part);
		const pinNamed = (n: string) => pins.find((p) => p.name === n)!;
		let shape: Shape = { kind: 'solo' };
		if (pins.length === 2) {
			const [a, b] = pins;
			const [la, lb] = [level(netOf(part, a)), level(netOf(part, b))];
			if (la === 0 && lb === 0) shape = { kind: 'across', left: a, right: b };
			else if (la === 0 || lb === 0) {
				const [inner, outer] = la === 0 ? [a, b] : [b, a];
				shape = { kind: 'upright', signal: inner, other: outer, standing: level(netOf(part, outer)) < 0 };
			}
		} else if (part.kind === 'potentiometer') {
			const [a, b, wiper] = ['a', 'b', 'wiper'].map(pinNamed);
			if (signal(netOf(part, a))) shape = { kind: 'across', left: a, right: b };
			else if (signal(netOf(part, b))) shape = { kind: 'across', left: b, right: a };
			else if (signal(netOf(part, wiper))) shape = { kind: 'side', wiper };
		}
		shapes.set(part.id, shape);
	}

	// What hangs off each signal net, and what runs along the line from it.
	const uprights = new Map<number, Instance[]>();
	const sides = new Map<number, Instance[]>();
	const acrosses = new Map<number, Instance[]>();
	const push = (map: Map<number, Instance[]>, net: number, part: Instance) => {
		if (!map.has(net)) map.set(net, []);
		if (!map.get(net)!.includes(part)) map.get(net)!.push(part);
	};
	for (const part of rest) {
		const shape = shapes.get(part.id)!;
		if (shape.kind === 'upright') push(uprights, netOf(part, shape.signal), part);
		else if (shape.kind === 'side') push(sides, netOf(part, shape.wiper), part);
		else if (shape.kind === 'across') {
			push(acrosses, netOf(part, shape.left), part);
			if (signal(netOf(part, shape.right))) push(acrosses, netOf(part, shape.right), part);
		}
	}

	// Nets the line cannot carry all the way, joined by name instead.
	const joinedByName = new Set<number>(names.keys());
	const rows: Item[][] = [];
	const placed = new Set<string>();
	const laid = new Set<number>();
	/** Where each net's run on a row begins, and whether a label already names it there. */
	const runs: Array<{ row: Item[]; index: number; net: number; labelled: boolean }> = [];
	const branches: Array<{ net: number; part: Instance; side?: boolean }> = [];

	const across = (row: Item[], net: number, part: Instance) => {
		placed.add(part.id);
		const shape = shapes.get(part.id) as Extract<Shape, { kind: 'across' }>;
		const [left, right] = netOf(part, shape.left) === net ? [shape.left, shape.right] : [shape.right, shape.left];
		const other = netOf(part, right);
		const rightNet = signal(other) ? other : null;
		row.push({ kind: 'across', part, left, right, leftNet: net, rightNet });
		if (rightNet === null) return;
		if (laid.has(rightNet)) {
			row.push({ kind: 'end', net: rightNet });
			joinedByName.add(rightNet);
			return;
		}
		lay(row, rightNet);
	};

	const lay = (row: Item[], net: number) => {
		const last = row[row.length - 1];
		runs.push({ row, index: row.length, net, labelled: last?.kind === 'start' && last.net === net });
		if (laid.has(net)) joinedByName.add(net);
		laid.add(net);
		const free = (list: Instance[] | undefined) => (list ?? []).filter((p) => !placed.has(p.id)).sort(byBoard);
		const up = free(uprights.get(net));
		const standing = up.filter((p) => (shapes.get(p.id) as { standing: boolean }).standing);
		const hanging = up.filter((p) => !(shapes.get(p.id) as { standing: boolean }).standing);
		for (let i = 0; i < Math.max(standing.length, hanging.length); i++) {
			row.push({ kind: 'slot', net, standing: standing[i], hanging: hanging[i] });
		}
		up.forEach((p) => placed.add(p.id));
		// One part beside the line, at its end; any more each end a row of their own.
		const [beside, ...besides] = free(sides.get(net));
		if (beside) {
			row.push({ kind: 'side', net, part: beside });
			placed.add(beside.id);
		}
		for (const part of besides) branches.push({ net, part, side: true });
		const next = free(acrosses.get(net));
		if (next.length === 0) return;
		// A part beside the line takes the end of it: anything further goes on a row of its own.
		const [first, ...more] = beside ? [undefined, ...next] : next;
		for (const part of more) branches.push({ net, part: part! });
		if (first) across(row, net, first);
	};

	/** The signal nets a part touches on the line. */
	const lineNets = (part: Instance): number[] => {
		const shape = shapes.get(part.id)!;
		const on =
			shape.kind === 'across'
				? [shape.left, shape.right]
				: shape.kind === 'upright'
					? [shape.signal]
					: shape.kind === 'side'
						? [shape.wiper]
						: [];
		return on.map((pin) => netOf(part, pin)).filter(signal);
	};
	/** Every part joined to this one along the line, in board order. */
	const component = (start: Instance): Instance[] => {
		const found = new Set([start]);
		const seen = new Set<number>();
		const queue = lineNets(start);
		while (queue.length > 0) {
			const net = queue.pop()!;
			if (seen.has(net)) continue;
			seen.add(net);
			for (const part of rest) {
				if (found.has(part) || !lineNets(part).includes(net)) continue;
				found.add(part);
				queue.push(...lineNets(part));
			}
		}
		return [...found].sort(byBoard);
	};

	for (const part of rest) {
		if (placed.has(part.id) || shapes.get(part.id)!.kind === 'solo') continue;
		const members = component(part);
		// The row starts where the signal comes in: a net the Uno drives, else
		// one a part feeds from a supply, else wherever the board starts.
		const root =
			members.flatMap(lineNets).find((net) => headerNet(net)) ??
			members
				.filter((p) => shapes.get(p.id)!.kind === 'upright' && (shapes.get(p.id) as { standing: boolean }).standing)
				.flatMap(lineNets)[0] ??
			lineNets(members[0])[0];
		const row: Item[] = [];
		rows.push(row);
		if (headerNet(root)) row.push({ kind: 'start', net: root });
		lay(row, root);
		while (branches.length > 0) {
			const { net, part: next, side } = branches.shift()!;
			if (placed.has(next.id)) continue;
			const branch: Item[] = [{ kind: 'start', net }];
			rows.push(branch);
			joinedByName.add(net);
			runs.push({ row: branch, index: 1, net, labelled: true });
			if (side) {
				branch.push({ kind: 'side', net, part: next });
				placed.add(next.id);
			} else across(branch, net, next);
		}
	}
	function headerNet(net: number): boolean {
		for (const [id, pins] of headerPins) {
			const board = parts.find((p) => p.id === id)!;
			if (pins.some((pin) => netOf(board, pin) === net)) return signal(net);
		}
		return false;
	}

	const solos = rest.filter((part) => !placed.has(part.id));
	if (solos.length > 0) rows.push(solos.map((part) => ({ kind: 'solo', part })));

	// A signal pin off the line is joined by name.
	for (const part of rest) {
		const shape = shapes.get(part.id)!;
		const online =
			shape.kind === 'across'
				? [shape.left, shape.right]
				: shape.kind === 'upright'
					? [shape.signal]
					: shape.kind === 'side'
						? [shape.wiper]
						: [];
		for (const pin of pinsOf(part)) {
			if (!online.includes(pin) && signal(netOf(part, pin))) joinedByName.add(netOf(part, pin));
		}
	}

	// Every run of a net joined by name carries its name, where it does not already start with it.
	for (const run of [...runs].reverse()) {
		if (!joinedByName.has(run.net) || run.labelled) continue;
		run.row.splice(run.index, 0, { kind: 'tap', net: run.net });
	}
	const netName = (net: number): string => {
		if (isGround(net)) return 'GND';
		if (!names.has(net)) {
			const candidate = madeUp();
			taken.add(candidate);
			names.set(net, candidate);
		}
		return names.get(net)!;
	};

	// Geometry.
	const instances: Instance[] = [];
	const wires: Wire[] = [];
	let serial = 0;
	const id = (what: string) => `${GENERATED}${what}-${++serial}`;
	const counts = { label: 0, ground: 0 };
	const usedNames = new Set(parts.map((part) => part.name));
	const designator = (prefix: string, kind: 'label' | 'ground') => {
		let candidate: string;
		do candidate = `${prefix}${++counts[kind]}`;
		while (usedNames.has(candidate));
		usedNames.add(candidate);
		return candidate;
	};
	const wire = (points: Point[]) => {
		if (points.length < 2 || (points[0].x === points[1].x && points[0].y === points[1].y)) return;
		wires.push({ id: id('wire'), points: points.map((p) => ({ x: p.x, y: p.y })) });
	};
	const label = (at: Point, direction: Direction, net: number): Instance => {
		const made: Instance = {
			id: id('label'),
			kind: 'label',
			name: designator('NET', 'label'),
			x: at.x,
			y: at.y,
			rotation: ROTATION_OF[direction],
			params: { ...defaultParams('label'), net: netName(net) }
		};
		instances.push(made);
		return made;
	};
	const ground = (at: Point): Instance => {
		const made: Instance = {
			id: id('ground'),
			kind: 'ground',
			name: designator('GND', 'ground'),
			x: at.x,
			y: at.y + STUB / 2,
			rotation: 0,
			params: defaultParams('ground')
		};
		instances.push(made);
		return made;
	};
	/** What goes on a pin whose net is not drawn as a wire: a ground symbol under it, else a label. */
	const attach = (at: Point, direction: Direction, net: number) => {
		// A pin alone on its net is left open, as on the board: a label there
		// would join nothing, and be what a compile warns of instead of the pin.
		// Unless somebody gave it a name, which has nowhere else to be.
		if (net < 0 || (!isGround(net) && !given.has(net) && (connectivity.nets[net]?.pins.length ?? 0) < 2)) return;
		if (isGround(net) && direction === 'down') ground(at);
		else label(at, direction, net);
	};
	const placedPart = (part: Instance, x: number, y: number, rotation: Rotation): Instance => {
		const copy: Instance = { ...part, x, y, rotation };
		instances.push(copy);
		return copy;
	};
	/** A part turned so that `first` is at `at` and `second` lies in `direction` from it. */
	const orient = (part: Instance, first: PinDef, second: PinDef, at: Point, direction: Direction): Instance => {
		const want = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[direction];
		for (const rotation of [0, 90, 180, 270] as const) {
			const p = rotatePoint(first.x, first.y, rotation);
			const q = rotatePoint(second.x, second.y, rotation);
			const dx = Math.sign(q.x - p.x);
			const dy = Math.sign(q.y - p.y);
			const straight = want[0] === 0 ? q.x === p.x : q.y === p.y;
			if (straight && dx === want[0] && dy === want[1]) return placedPart(part, at.x - p.x, at.y - p.y, rotation);
		}
		return placedPart(part, at.x - first.x, at.y - first.y, 0);
	};
	/** The way a placed part's pin points, out from the part. */
	const facing = (part: Instance, pin: PinDef): Direction => {
		const p = transformPoint(pin.x, pin.y, part.rotation, part.mirrored);
		if (Math.abs(p.x) >= Math.abs(p.y)) return p.x < 0 ? 'left' : 'right';
		return p.y < 0 ? 'up' : 'down';
	};
	/** Every pin of a placed part not on the line gets what its net needs. */
	const attachRest = (copy: Instance, online: readonly PinDef[]) => {
		for (const pin of pinsOf(copy)) {
			if (online.includes(pin)) continue;
			attach(pinPosition(copy, pin), facing(copy, pin), netOf(copy, pin));
		}
	};
	/**
	 * The same for a module, whose legs are nearer each other than two labels
	 * can be: their wires spread to 20 apart first. The outermost turns first,
	 * so none crosses another.
	 */
	const attachSpread = (copy: Instance) => {
		const joined = (net: number) => net >= 0 && (isGround(net) || (connectivity.nets[net]?.pins.length ?? 0) > 1);
		for (const side of ['left', 'right'] as const) {
			const pins = pinsOf(copy)
				.filter((pin) => facing(copy, pin) === side)
				.sort((a, b) => a.y - b.y);
			const close = pins.some((pin, i) => i > 0 && pin.y - pins[i - 1].y < 20);
			const middle = Math.floor((pins.length - 1) / 2);
			const out = side === 'left' ? -10 : 10;
			for (const [i, pin] of pins.entries()) {
				const at = pinPosition(copy, pin);
				const net = netOf(copy, pin);
				if (!joined(net)) continue;
				if (!close) {
					attach(at, side, net);
					continue;
				}
				const turn = at.x + out * (1 + Math.min(i, pins.length - 1 - i));
				const end = { x: at.x + out * (2 + middle), y: at.y - pin.y + pins[middle].y + (i - middle) * 20 };
				wire(end.y === at.y ? [at, end] : [at, { x: turn, y: at.y }, { x: turn, y: end.y }, end]);
				attach(end, side, net);
			}
		}
		// A row of legs below or above goes half to each side, the outermost turning first.
		for (const edge of ['down', 'up'] as const) {
			const legs = pinsOf(copy)
				.filter((pin) => facing(copy, pin) === edge)
				.sort((a, b) => pinPosition(copy, a).x - pinPosition(copy, b).x);
			// One leg above has room for its label where it is.
			if (edge === 'up' && legs.length < 2) {
				for (const pin of legs) attach(pinPosition(copy, pin), 'up', netOf(copy, pin));
				continue;
			}
			const half = Math.ceil(legs.length / 2);
			for (const [i, pin] of legs.entries()) {
				const net = netOf(copy, pin);
				if (!joined(net)) continue;
				const side = i < half ? 'left' : 'right';
				const outermost = side === 'left' ? legs[0] : legs[legs.length - 1];
				const at = pinPosition(copy, pin);
				const run = 20 * (1 + (side === 'left' ? i : legs.length - 1 - i));
				const turn = { x: at.x, y: at.y + (edge === 'down' ? run : -run) };
				const end = { x: pinPosition(copy, outermost).x + (side === 'left' ? -20 : 20), y: turn.y };
				wire([at, turn, end]);
				attach(end, side, net);
			}
		}
	};

	// The parts on the left: boards one under another, then batteries beside them.
	const extent = (from: number) => {
		let box = { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity };
		for (const instance of instances.slice(from)) {
			const b = instanceBounds(instance);
			box = {
				top: Math.min(box.top, b.y),
				bottom: Math.max(box.bottom, b.y + b.h),
				left: Math.min(box.left, b.x),
				right: Math.max(box.right, b.x + b.w)
			};
		}
		return box;
	};
	const sourceBoards = sources.filter(isBoard);
	const batteries = sources.filter(isCell);
	let boardY = 0;
	for (const board of sourceBoards) {
		const from = instances.length;
		const wiresFrom = wires.length;
		const copy = placedPart(board, 0, 0, 0);
		layHeader(copy, headerPins.get(board.id) ?? []);
		const drawn = extent(from);
		const shift = onLattice(boardY - drawn.top);
		copy.y += shift;
		for (const made of instances.slice(from + 1)) made.y += shift;
		for (const made of wires.slice(wiresFrom)) for (const p of made.points) p.y += shift;
		boardY += drawn.bottom - drawn.top + ROW_GAP * 2;
	}
	const boardsBox = extent(0);
	function layHeader(board: Instance, pins: PinDef[]) {
		for (const side of ['up', 'down'] as const) {
			// Right to left, each further out than the last, so no label crosses
			// the lead of the one beside it.
			const row = pins
				.filter((pin) => facing(board, pin) === side)
				.sort((a, b) => pinPosition(board, b).x - pinPosition(board, a).x);
			let reach = 0;
			let previous = 0;
			for (const pin of row) {
				const net = netOf(board, pin);
				const symbol = side === 'down' && isGround(net);
				const before = symbol ? 0 : 8;
				const after = symbol ? STUB : 8;
				reach = reach === 0 ? STUB + before : reach + previous + STEP_GAP + before;
				previous = after;
				reach = Math.ceil(reach / 10) * 10;
				const at = pinPosition(board, pin);
				const end = { x: at.x, y: at.y + (side === 'up' ? -reach : reach) };
				wire([at, end]);
				if (symbol) ground(end);
				else label(end, 'right', net);
			}
		}
	}

	const left = sourceBoards.length > 0 ? boardsBox.left : 0;
	let right = sourceBoards.length > 0 ? boardsBox.right : 0;
	let batteryX = sourceBoards.length > 0 ? onLattice(left - COLUMN_GAP) - 20 : 0;
	for (const battery of batteries) {
		const [plus, minus] = ['plus', 'minus'].map((n) => pinsOf(battery).find((p) => p.name === n)!);
		const copy = orient(battery, plus, minus, { x: batteryX, y: -30 }, 'down');
		attachRest(copy, []);
		const b = instanceBounds(copy);
		if (sourceBoards.length === 0) right = Math.max(right, b.x + b.w + 40);
		batteryX -= COLUMN_GAP;
	}
	const sourcesBox = extent(0);

	// The rows, each laid out along y = 0 and then moved under the one before.
	const x0 = onLattice(right + COLUMN_GAP);
	const rowsFrom = instances.length;
	const rowWiresFrom = wires.length;
	let rowTop = null as number | null;
	for (const row of rows) {
		const first = instances.length;
		const firstWire = wires.length;
		/** Where each net's runs touch the line, by run. */
		const touches: Array<{ net: number; xs: number[]; uprights: number }> = [];
		// A part on the line ends the run on its left, even of the same net:
		// with both legs on one net, a wire from one to the other would run through it.
		const touch = (net: number, x: number, uprights = 0, fresh = false) => {
			let current = touches[touches.length - 1];
			if (!current || current.net !== net || fresh) touches.push((current = { net, xs: [], uprights: 0 }));
			current.xs.push(x);
			current.uprights += uprights;
		};
		const stubs: Array<{ net: number; points: Point[] }> = [];
		let cursor = x0;
		let lastRight: Point | null = null;
		let printed = false;
		for (const item of row) {
			switch (item.kind) {
				case 'start': {
					const at = { x: cursor + LABEL_RUN, y: 0 };
					label(at, 'left', item.net);
					touch(item.net, at.x);
					cursor = at.x;
					break;
				}
				case 'tap': {
					const at = { x: cursor + 30, y: 0 };
					label(at, 'up', item.net);
					touch(item.net, at.x);
					cursor += 60;
					break;
				}
				case 'slot': {
					const cx = cursor + 30;
					if (item.standing) {
						const shape = shapes.get(item.standing.id) as Extract<Shape, { kind: 'upright' }>;
						const copy = orient(item.standing, shape.signal, shape.other, { x: cx, y: -STUB }, 'up');
						attachRest(copy, [shape.signal]);
						stubs.push({ net: item.net, points: [{ x: cx, y: -STUB }, { x: cx, y: 0 }] });
					}
					if (item.hanging) {
						const shape = shapes.get(item.hanging.id) as Extract<Shape, { kind: 'upright' }>;
						const copy = orient(item.hanging, shape.signal, shape.other, { x: cx, y: STUB }, 'down');
						attachRest(copy, [shape.signal]);
						stubs.push({ net: item.net, points: [{ x: cx, y: 0 }, { x: cx, y: STUB }] });
					}
					touch(item.net, cx, (item.standing ? 1 : 0) + (item.hanging ? 1 : 0));
					cursor += SLOT;
					break;
				}
				case 'side': {
					const shape = shapes.get(item.part.id) as Extract<Shape, { kind: 'side' }>;
					const at = { x: cursor + 20, y: 0 };
					const p = rotatePoint(shape.wiper.x, shape.wiper.y, 270);
					const copy = placedPart(item.part, at.x - p.x, at.y - p.y, 270);
					attachRest(copy, [shape.wiper]);
					touch(item.net, at.x);
					cursor += SLOT + 20;
					break;
				}
				case 'across': {
					const at = { x: cursor + 20, y: 0 };
					const copy = orient(item.part, item.left, item.right, at, 'right');
					const end = pinPosition(copy, item.right);
					touch(item.leftNet, at.x);
					if (item.rightNet !== null) touch(item.rightNet, end.x, 0, true);
					attachRest(copy, item.rightNet === null ? [item.left] : [item.left, item.right]);
					lastRight = end;
					cursor = end.x;
					if (item.rightNet === null) cursor += LABEL_RUN;
					printed = true;
					break;
				}
				case 'end': {
					label(lastRight!, 'right', item.net);
					cursor += LABEL_RUN;
					break;
				}
				case 'solo': {
					const pins = pinsOf(item.part);
					const cx = cursor + 30;
					if (pins.length === 2) {
						const [a, b] = [...pins].sort((p, q) => level(netOf(item.part, p)) - level(netOf(item.part, q)));
						const copy = orient(item.part, a, b, { x: cx, y: -30 }, 'down');
						attachRest(copy, []);
					} else {
						const copy = placedPart(item.part, 0, 0, 0);
						const bounds = instanceBounds(copy);
						// A symbol's box need not start on the grid, as a relay's does not: its pins do.
						copy.x = Math.ceil((cursor + 40 - bounds.x) / 10) * 10;
						if (moduleOf(item.part.kind)) {
							copy.x += 40;
							cursor += 80;
							attachSpread(copy);
						} else attachRest(copy, []);
						// A transistor is 42 wide, and what comes after it is on the grid.
						cursor += onLattice(bounds.w) + 40;
					}
					cursor += SLOT;
					break;
				}
			}
		}
		// The line: one straight wire for each run, from its first touch to its last.
		for (const run of touches) {
			const xs = [...new Set(run.xs)].sort((a, b) => a - b);
			if (xs.length > 1) wire([{ x: xs[0], y: 0 }, { x: xs[xs.length - 1], y: 0 }]);
		}
		// A part standing or hanging on its own, with nothing else on its net, needs no line to stand on.
		const lone = new Set(touches.filter((run) => run.xs.length === 1 && run.uprights === 1).map((run) => run.net));
		for (const stub of stubs) if (!lone.has(stub.net)) wire(stub.points);

		// Move the row into place, below the one before.
		const placedHere = instances.slice(first);
		let minY = 0;
		let maxY = 0;
		for (const instance of placedHere) {
			const bounds = instanceBounds(instance);
			minY = Math.min(minY, bounds.y);
			maxY = Math.max(maxY, bounds.y + bounds.h);
		}
		if (printed) {
			minY = Math.min(minY, -PRINT);
			maxY = Math.max(maxY, PRINT);
		}
		const baseline: number = rowTop === null ? 0 : onLattice(rowTop - minY);
		for (const instance of placedHere) instance.y += baseline;
		for (const made of wires.slice(firstWire)) for (const point of made.points) point.y += baseline;
		rowTop = baseline + maxY + ROW_GAP;
	}
	// Beside a board, the rows stand level with the middle of it, where they
	// are read with it; beside a battery alone, the first row is level with it.
	if (sourceBoards.length > 0 && rows.length > 0) {
		const block = extent(rowsFrom);
		const shift = onLattice(sourcesBox.top + Math.max(0, (sourcesBox.bottom - sourcesBox.top - (block.bottom - block.top)) / 2) - block.top);
		for (const made of instances.slice(rowsFrom)) made.y += shift;
		for (const made of wires.slice(rowWiresFrom)) for (const p of made.points) p.y += shift;
	}
	return {
		...schematic,
		instances,
		wires,
		groups: []
	};
}

/**
 * The document's pins grouped by net, with every net on 0 V as one group
 * marked so: what a drawing and a board must agree on. Ground symbols are not
 * joined into one net by the connectivity, only by the netlist, so a drawing
 * with a ground symbol under each part has as many ground nets as symbols.
 */
export function circuitPartition(connectivity: Connectivity, parts: ReadonlySet<string>): string {
	const byNet = new Map<string, string[]>();
	for (const net of connectivity.nets) {
		const key = net.isGround ? '0V' : String(net.index);
		for (const ref of net.pins) {
			if (!parts.has(ref.instance.id)) continue;
			if (!byNet.has(key)) byNet.set(key, []);
			byNet.get(key)!.push(pinKey(ref.instance.id, ref.pin.name));
		}
	}
	return [...byNet.entries()]
		.map(([key, pins]) => `${key === '0V' ? '0V: ' : ''}${pins.sort().join(' ')}`)
		.sort()
		.join(' | ');
}

/**
 * Why a generated schematic does not stand for its board, or null when it
 * does: the document's own pins on the same nets, and the same of them on 0 V.
 * The parts the drawing adds, labels and ground symbols, are left out; the
 * ground the lowering adds for a battery is, too.
 */
export function generatedMismatch(
	schematic: Schematic,
	generated: Schematic,
	connectivity: Connectivity,
	/** The drawing's own connectivity, when it is already built. */
	generatedConnectivity: Connectivity = buildConnectivity(generated)
): string | null {
	const parts = new Set(schematic.instances.map((part) => part.id));
	const board = circuitPartition(connectivity, parts);
	const drawn = circuitPartition(generatedConnectivity, parts);
	if (board === drawn) return null;
	return `The drawing joins ${drawn}, where the board joins ${board}.`;
}

/** A board's schematic as it is shown: the drawing, and its nets numbered as the board's. */
export interface BoardDrawing {
	schematic: Schematic;
	/**
	 * The drawing's connectivity, each net numbered as the board's net that
	 * holds the same pins. What is run is the board, so every result keyed by
	 * net, a voltage, a probe's colour, a net lit on hover, is the board's and
	 * lands on the drawing through this.
	 */
	connectivity: Connectivity;
}

/**
 * A drawing's connectivity renumbered onto a board's: each of its nets takes
 * the index of the board's net that holds one of the same pins. The two must
 * already agree (`generatedMismatch`), which makes that one to one but for 0 V,
 * where every ground symbol's net is the board's one ground net. A net of the
 * drawing that holds no pin of the document is left out.
 */
export function onBoardNets(drawn: Connectivity, board: Connectivity, parts: ReadonlySet<string>): Connectivity {
	const index = new Map<number, number>();
	for (const [pin, net] of drawn.netOfPin) {
		if (index.has(net) || !parts.has(pin.slice(0, pin.lastIndexOf(':')))) continue;
		const there = board.netOfPin.get(pin);
		if (there !== undefined) index.set(net, there);
	}
	const nets = board.nets.map((net) => ({ ...net, points: [] as string[], pins: [] as typeof net.pins }));
	for (const net of drawn.nets) {
		const there = index.get(net.index);
		if (there === undefined) continue;
		nets[there].points.push(...net.points);
		nets[there].pins.push(...net.pins);
	}
	const renumber = (map: Map<string, number>) => {
		const out = new Map<string, number>();
		for (const [key, net] of map) {
			const there = index.get(net);
			if (there !== undefined) out.set(key, there);
		}
		return out;
	};
	return {
		nets,
		netOfPoint: renumber(drawn.netOfPoint),
		netOfPin: renumber(drawn.netOfPin),
		...(drawn.lone ? { lone: drawn.lone } : {})
	};
}

/**
 * A board's schematic, ready to show, or why it is not: a drawing that does
 * not stand for its board is never shown. `board` is the board's own
 * connectivity, the one its compile was made from.
 */
export function drawBoard(
	schematic: Schematic,
	breadboard: Breadboard,
	board: Connectivity
): BoardDrawing | { refused: string } {
	const drawn = generateSchematic(schematic, breadboard, board);
	const connectivity = buildConnectivity(drawn);
	const refused = generatedMismatch(schematic, drawn, board, connectivity);
	if (refused) return { refused };
	const parts = new Set(schematic.instances.map((part) => part.id));
	return { schematic: drawn, connectivity: onBoardNets(connectivity, board, parts) };
}
