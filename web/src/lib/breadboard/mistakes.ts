/**
 * The beginner's mistakes, found on the board and said in its own words: a
 * part shorted by its own strip or by a jumper, a push button turned the
 * wrong way, a leg or a jumper end with nothing beside it, a rail nothing
 * powers, a battery with no way back to 0 V and, during a run, an LED the
 * wrong way round.
 *
 * Each is read from where the legs and jumper ends are, and from the lowered
 * connectivity. None changes what is simulated: a board wired wrong still
 * runs, and runs wrong, as it would on the bench.
 */

import { later, listed, sentences } from '../i18n';
import { chipOf, definitionFor, type Instance, type Schematic } from '../schematic/model';
import { shortedWarning } from '../schematic/netlist';
import { pinKey, type Connectivity } from '../schematic/nets';
import { formatWithUnit } from '../units';
import { PITCH, holeAtOffset, holeOffset, railName, stripOf, type Sign, type Side } from './board';
import { footprintOf, socketPrint } from './footprints';
import { LOWERED_GROUND, holeKey, type Breadboard, type CompiledBreadboard, type Jumper, type LegEnd } from './lower';
import { moduleOf } from './modules';

export interface BoardMistake {
	/**
	 * Which finding this is, unique on the board and the same while it lasts,
	 * whatever its message says: what the issues box keys and hovers by.
	 */
	id: string;
	/** What is wrong and where, for the issues box. */
	message: string;
	/** The strips it is about, by `stripKey`: marked on the board. */
	strips: string[];
	/** The parts and jumpers it is about, by id: marked on the board. */
	marks: string[];
	/** What a click on it selects: the part or jumper it is about, if any. */
	select: string | null;
	/** The compile's own warning this one says better, left out of the list beside it. */
	replaces?: string;
}

/** The compile's warnings, less those a mistake on the board says better. */
export function unreplaced(warnings: string[], mistakes: readonly BoardMistake[]): string[] {
	const replaced = new Set(mistakes.flatMap((m) => (m.replaces ? [m.replaces] : [])));
	return replaced.size === 0 ? warnings : warnings.filter((warning) => !replaced.has(warning));
}

/**
 * A strip is only unique on its board, so it is known by both: `bb1:12 a-e`,
 * `bb1:top +`. A socket of the Uno is a strip of one: `u1:D13`.
 */
export function stripKey(holder: string, strip: string): string {
	return `${holder}:${strip}`;
}

/** Something plugged into a strip: a part's leg or a jumper's end. */
type Occupant =
	| { kind: 'leg'; part: Instance; leg: string; pin: string; hole: string }
	| { kind: 'jumper'; jumper: Jumper; end: 'from' | 'to'; hole: string };

/** One conductor between two strips that is not a strip: a jumper, or legs joined inside a part. */
type Link =
	| { kind: 'jumper'; jumper: Jumper; a: string; b: string }
	| { kind: 'legs'; part: Instance; names: [string, string]; a: string; b: string }
	| { kind: 'pins'; part: Instance; names: [string, string]; a: string; b: string };

interface Plugged {
	boards: ReadonlySet<string>;
	instances: ReadonlyMap<string, Instance>;
	/** What is in each strip and socket, by `stripKey`. */
	occupants: Map<string, Occupant[]>;
	links: Link[];
}

/** The strip or socket an end is in, by `stripKey`; null in the air or in a hole that is not there. */
function nodeOf(plugged: Plugged, end: LegEnd): string | null {
	if (!('on' in end)) return null;
	if (plugged.boards.has(end.on)) {
		const strip = stripOf(end.hole);
		return strip ? stripKey(end.on, strip) : null;
	}
	return plugged.instances.has(end.on) ? stripKey(end.on, end.hole) : null;
}

function isSocket(plugged: Plugged, node: string): boolean {
	return !plugged.boards.has(node.slice(0, node.indexOf(':')));
}

/** Where everything is plugged in, and what joins one strip to another besides the strips. */
function plug(schematic: Schematic, breadboard: Breadboard): Plugged {
	const plugged: Plugged = {
		boards: new Set(breadboard.boards.map((board) => board.id)),
		instances: new Map(schematic.instances.map((instance) => [instance.id, instance] as const)),
		occupants: new Map(),
		links: []
	};
	const occupy = (node: string, occupant: Occupant) => {
		const list = plugged.occupants.get(node);
		if (list) list.push(occupant);
		else plugged.occupants.set(node, [occupant]);
	};

	for (const placement of breadboard.placements) {
		const part = plugged.instances.get(placement.part);
		const footprint = part && footprintOf(part.kind);
		if (!part || !footprint) continue;
		const first = new Map<string, { leg: string; node: string }>();
		for (const leg of footprint.legs) {
			const end = placement.legs[leg.name];
			const node = end && nodeOf(plugged, end);
			if (!end || !node || !('on' in end)) continue;
			occupy(node, { kind: 'leg', part, leg: leg.name, pin: leg.pin, hole: end.hole });
			// Two legs on one pin are one conductor, as a push button's pairs are.
			const before = first.get(leg.pin);
			if (!before) first.set(leg.pin, { leg: leg.name, node });
			else if (before.node !== node) {
				plugged.links.push({ kind: 'legs', part, names: [before.leg, leg.name], a: before.node, b: node });
			}
		}
	}

	for (const jumper of breadboard.jumpers) {
		const from = nodeOf(plugged, jumper.from);
		const to = nodeOf(plugged, jumper.to);
		if (from && 'on' in jumper.from) occupy(from, { kind: 'jumper', jumper, end: 'from', hole: jumper.from.hole });
		if (to && 'on' in jumper.to) occupy(to, { kind: 'jumper', jumper, end: 'to', hole: jumper.to.hole });
		if (from && to && from !== to) plugged.links.push({ kind: 'jumper', jumper, a: from, b: to });
	}

	// A board's pins that are one copper, as the Uno's three GND pins are.
	for (const instance of schematic.instances) {
		for (const group of chipOf(instance.kind)?.joined ?? []) {
			for (const other of group.slice(1)) {
				plugged.links.push({
					kind: 'pins',
					part: instance,
					names: [group[0], other],
					a: stripKey(instance.id, group[0]),
					b: stripKey(instance.id, other)
				});
			}
		}
	}
	return plugged;
}

/** How a hole or socket is printed: `c12`, `U1 13`. */
function holeName(plugged: Plugged, end: LegEnd): string {
	if (!('on' in end)) return later('the air');
	const holder = plugged.boards.has(end.on) ? undefined : plugged.instances.get(end.on);
	return holder ? `${holder.name} ${socketPrint(holder, end.hole)}` : end.hole;
}

/** How a strip or socket is printed: `12 a-e`, `top +`, `U1 13`. */
function stripName(plugged: Plugged, node: string): string {
	const cut = node.indexOf(':');
	const holder = node.slice(0, cut);
	const name = node.slice(cut + 1);
	const instance = plugged.boards.has(holder) ? undefined : plugged.instances.get(holder);
	if (instance) return `${instance.name} ${socketPrint(instance, name)}`;
	const [side, sign] = name.split(' ');
	if (side === 'top') return later('top {sign}', { sign });
	return side === 'bottom' ? later('bottom {sign}', { sign }) : name;
}

/** A rail as a sentence names it, `the top + rail`, or null for a strip that is not one. */
function railCalled(rail: string): string | null {
	const [side, sign] = rail.split(' ');
	if (side === 'top') return later('the top {sign} rail', { sign });
	return side === 'bottom' ? later('the bottom {sign} rail', { sign }) : null;
}

/** A strip as a sentence names it: `strip 12 a-e`, `the top + rail`, `socket U1 13`. */
function inStrip(plugged: Plugged, node: string): string {
	const name = stripName(plugged, node);
	if (isSocket(plugged, node)) return later('socket {name}', { name });
	return railCalled(node.slice(node.indexOf(':') + 1)) ?? later('strip {name}', { name });
}

/** A leg as a sentence names it: `D1's cathode`, `BT1's minus lead`, `R1's leg a`. */
function legName(part: Instance, leg: string): string {
	const name = part.name;
	if (part.kind === 'led') {
		return leg === 'anode' ? later("{name}'s anode", { name }) : later("{name}'s cathode", { name });
	}
	if (part.kind === 'battery') {
		return leg === 'plus' ? later("{name}'s plus lead", { name }) : later("{name}'s minus lead", { name });
	}
	if (part.kind === 'potentiometer' && leg === 'wiper') return later("{name}'s wiper", { name });
	return later("{name}'s leg {leg}", { name, leg });
}

/** A link as a sentence names it, read from `from`: `the jumper from c12 to c20`. */
function linkName(plugged: Plugged, link: Link, from: string): string {
	switch (link.kind) {
		case 'jumper': {
			const [near, far] = nodeOf(plugged, link.jumper.from) === from ? ['from', 'to'] as const : ['to', 'from'] as const;
			return later('the jumper from {start} to {end}', {
				start: holeName(plugged, link.jumper[near]),
				end: holeName(plugged, link.jumper[far])
			});
		}
		case 'legs':
			return later("{part}'s legs {first} and {second}", {
				part: link.part.name,
				first: link.names[0],
				second: link.names[1]
			});
		case 'pins':
			return later("{part}'s pins {first} and {second}", {
				part: link.part.name,
				first: link.names[0],
				second: link.names[1]
			});
	}
}

/** A part shorted by something else: `links` is what joins the two strips, empty when nothing plugged in does. */
function joinedBy(
	part: Instance,
	single: boolean,
	values: { part: string; start: string; end: string; links: string }
): string {
	if (part.kind === 'pushbutton') {
		if (!values.links) return later('{part} is always closed: its sides are in {start} and {end}, and these are joined.', values);
		return single
			? later('{part} is always closed: its sides are in {start} and {end}, and {links} joins them.', values)
			: later('{part} is always closed: its sides are in {start} and {end}, and {links} join them.', values);
	}
	if (part.kind === 'battery') {
		if (!values.links) return later('{part} is shorted: its leads are in {start} and {end}, and these are joined.', values);
		return single
			? later('{part} is shorted: its leads are in {start} and {end}, and {links} joins them.', values)
			: later('{part} is shorted: its leads are in {start} and {end}, and {links} join them.', values);
	}
	if (!values.links) return later('{part} is shorted: its legs are in {start} and {end}, and these are joined.', values);
	return single
		? later('{part} is shorted: its legs are in {start} and {end}, and {links} joins them.', values)
		: later('{part} is shorted: its legs are in {start} and {end}, and {links} join them.', values);
}

/**
 * The fewest links from any of `from` to any of `to`, each with the strip it
 * is crossed from, leaving out the links inside the part `except`; null when
 * none join them.
 */
function pathBetween(
	plugged: Plugged,
	from: readonly string[],
	to: ReadonlySet<string>,
	except: string
): Array<{ link: Link; at: string }> | null {
	const adjacent = new Map<string, Link[]>();
	for (const link of plugged.links) {
		if (link.kind !== 'jumper' && link.part.id === except) continue;
		for (const node of [link.a, link.b]) {
			const list = adjacent.get(node);
			if (list) list.push(link);
			else adjacent.set(node, [link]);
		}
	}
	const came = new Map<string, { link: Link; at: string } | null>(from.map((node) => [node, null] as const));
	const queue = [...from];
	for (let i = 0; i < queue.length; i++) {
		const node = queue[i];
		if (to.has(node)) {
			const path: Array<{ link: Link; at: string }> = [];
			for (let step = came.get(node); step; step = came.get(step.at)) path.unshift(step);
			return path;
		}
		for (const link of adjacent.get(node) ?? []) {
			const next = link.a === node ? link.b : link.a;
			if (came.has(next)) continue;
			came.set(next, { link, at: node });
			queue.push(next);
		}
	}
	return null;
}

/** Nets joined through parts, for asking what a net can reach; `skip` leaves one part out. */
function reach(connectivity: Connectivity, schematic: Schematic, skip: string | null): (net: number) => number {
	const parent = connectivity.nets.map((_, i) => i);
	const find = (i: number): number => {
		while (parent[i] !== i) i = parent[i] = parent[parent[i]];
		return i;
	};
	for (const instance of schematic.instances) {
		// A module takes its power from the board, and gives none.
		if (instance.id === skip || moduleOf(instance.kind)) continue;
		// A board's supplies, ground, driven ports and pulled-up pins are all
		// held against its 0 V; VIN and AREF are held by nothing, and join nothing.
		const board = chipOf(instance.kind)?.board ? boardSources(instance.kind) : null;
		const nets = definitionFor(instance)
			.pins.filter((pin) => !board || board.has(pin.name))
			.map((pin) => connectivity.netOfPin.get(pinKey(instance.id, pin.name)))
			.filter((net): net is number => net !== undefined);
		for (const net of nets.slice(1)) parent[find(net)] = find(nets[0]);
	}
	return find;
}

/**
 * The pins of a board on its cable, as the Uno is, that can power a rail:
 * its supplies and ground, the port pins its program drives, and a pin it
 * pulls up, as RESET. Not VIN or AREF, which nothing on the board holds.
 */
function boardSources(kind: string): ReadonlySet<string> {
	const chip = chipOf(kind);
	const pins = new Set<string>();
	if (!chip?.board) return pins;
	if (chip.power) {
		for (const rail of Object.keys(chip.power.rails)) pins.add(rail);
		pins.add(chip.power.ground);
	}
	for (const block of chip.blocks ?? []) {
		for (const port of block.ports ?? []) pins.add(block.legs?.[port] ?? port);
	}
	for (const pin of Object.keys(chip.pullUps ?? {})) pins.add(pin);
	for (const group of chip.joined ?? []) if (group.some((pin) => pins.has(pin))) group.forEach((pin) => pins.add(pin));
	return pins;
}

/** Can this pin power a rail: a battery's, a supply's, the reference, or a board's that drives? */
function powers(instance: Instance, pin: string): boolean {
	if (instance.kind === 'battery' || instance.kind === 'supply' || instance.kind === 'ground') return true;
	return boardSources(instance.kind).has(pin);
}

/**
 * The mistakes on a board that can be seen without running it: shorts,
 * a button turned the wrong way, floating legs and jumper ends, rails with
 * nothing powering them, and batteries with no path to 0 V.
 */
export function findMistakes(schematic: Schematic, breadboard: Breadboard, board: CompiledBreadboard): BoardMistake[] {
	const plugged = plug(schematic, breadboard);
	const { connectivity } = board.compiled;
	const mistakes: BoardMistake[] = [];
	const occupants = (node: string) => plugged.occupants.get(node) ?? [];

	// Each placed part's legs, by pin: the strips they are in, and those in the air.
	const placed = breadboard.placements.flatMap((placement) => {
		const part = plugged.instances.get(placement.part);
		const footprint = part && footprintOf(part.kind);
		if (!part || !footprint) return [];
		const pins = new Map<string, { legs: string[]; nodes: string[] }>();
		const air: string[] = [];
		for (const leg of footprint.legs) {
			const end = placement.legs[leg.name];
			const node = end && nodeOf(plugged, end);
			// A leg with no end stored, as one left in a socket of a deleted Uno, is out of any hole too.
			if (!end || !('on' in end)) air.push(leg.name);
			if (!node) continue;
			const entry = pins.get(leg.pin) ?? { legs: [], nodes: [] };
			entry.legs.push(leg.name);
			if (!entry.nodes.includes(node)) entry.nodes.push(node);
			pins.set(leg.pin, entry);
		}
		return [{ part, pins, air }];
	});

	// Shorts: a two-pin part whose pins are one conductor.
	for (const { part, pins } of placed) {
		const names = definitionFor(part).pins.map((pin) => pin.name);
		if (names.length !== 2) continue;
		const [one, two] = names.map((name) => pins.get(name));
		if (!one || !two) continue;
		const shared = one.nodes.find((node) => two.nodes.includes(node));
		const net = connectivity.netOfPin.get(pinKey(part.id, names[0]));
		const sameNet = net !== undefined && net === connectivity.netOfPin.get(pinKey(part.id, names[1]));
		const replaces = sameNet ? shortedWarning(part.name) : undefined;
		if (shared) {
			const where = inStrip(plugged, shared);
			const message =
				part.kind === 'pushbutton'
					? later('{part} is always closed: a leg of each side is in {where}. Turn it a quarter turn.', { part: part.name, where })
					: part.kind === 'battery'
						? later('Both leads of {part} are in {where}. This shorts the battery.', { part: part.name, where })
						: later('Both legs of {part} are in {where}, so no current goes through it.', { part: part.name, where });
			mistakes.push({ id: `short:${part.id}`, message, strips: [shared], marks: [part.id], select: part.id, replaces });
			continue;
		}
		if (!sameNet) continue;
		const path = pathBetween(plugged, one.nodes, new Set(two.nodes), part.id);
		const start = path?.[0]?.at ?? one.nodes[0];
		const last = path?.[path.length - 1];
		const end = last ? (last.link.a === last.at ? last.link.b : last.link.a) : two.nodes[0];
		// One jumper joins them; two jumpers, or a part's two legs, join them.
		const single = path?.length === 1 && path[0].link.kind === 'jumper';
		const message = joinedBy(part, single, {
			part: part.name,
			start: stripName(plugged, start),
			end: stripName(plugged, end),
			links: listed((path ?? []).map((step) => linkName(plugged, step.link, step.at)))
		});
		const marks = [part.id];
		for (const step of path ?? []) {
			const id = step.link.kind === 'jumper' ? step.link.jumper.id : step.link.part.id;
			if (!marks.includes(id)) marks.push(id);
		}
		mistakes.push({ id: `short:${part.id}`, message, strips: [start, end], marks, select: part.id, replaces });
	}

	// Floating legs: one in the air, or a pin whose strips have nothing else in them.
	for (const { part, pins, air } of placed) {
		for (const leg of air) {
			const message = later('{leg} is not plugged in.', { leg: legName(part, leg) });
			mistakes.push({ id: `air:${part.id}:${leg}`, message, strips: [], marks: [part.id], select: part.id });
		}
		for (const [pin, { legs, nodes }] of pins) {
			const alone = nodes.every(
				(node) =>
					!isSocket(plugged, node) &&
					occupants(node).every((o) => o.kind === 'leg' && o.part.id === part.id && o.pin === pin)
			);
			if (!alone) continue;
			const strips = listed(nodes.map((node) => stripName(plugged, node)));
			const message =
				legs.length === 1
					? later('{leg} is in {strip} and nothing else is.', {
							leg: legName(part, legs[0]),
							strip: inStrip(plugged, nodes[0])
						})
					: part.kind === 'battery'
						? later("{part}'s leads {legs} are in {strips}, and nothing else is.", {
								part: part.name,
								legs: listed(legs),
								strips
							})
						: later("{part}'s legs {legs} are in {strips}, and nothing else is.", {
								part: part.name,
								legs: listed(legs),
								strips
							});
			mistakes.push({ id: `alone:${part.id}:${pin}`, message, strips: nodes, marks: [part.id], select: part.id });
		}
	}

	// Jumper ends with nothing beside them, and the nearest thing a hole away.
	for (const jumper of breadboard.jumpers) {
		const ends = [
			['from', 'to'],
			['to', 'from']
		] as const;
		if (!('on' in jumper.from) && !('on' in jumper.to)) {
			const message = later('A jumper is not plugged in.');
			mistakes.push({ id: `air:${jumper.id}`, message, strips: [], marks: [jumper.id], select: jumper.id });
			continue;
		}
		for (const [near, far] of ends) {
			const end = jumper[near];
			const other = holeName(plugged, jumper[far]);
			if (!('on' in end)) {
				mistakes.push({
					id: `air:${jumper.id}:${near}`,
					message: later('One end of the jumper from {other} is not plugged in.', { other }),
					strips: [],
					marks: [jumper.id],
					select: jumper.id
				});
				continue;
			}
			const node = nodeOf(plugged, end);
			if (!node || isSocket(plugged, node) || occupants(node).length > 1) continue;
			const beside = besideHole(plugged, end, node);
			mistakes.push({
				id: `alone:${jumper.id}:${near}`,
				message: sentences([
					later('The jumper from {other} ends in {hole}, where nothing else is.', { other, hole: end.hole }),
					...(beside ? [beside] : [])
				]),
				strips: [node],
				marks: [jumper.id],
				select: jumper.id
			});
		}
	}

	// Rails with something in them and no path to anything that powers them.
	const reached = reach(connectivity, board.lowered.schematic, null);
	const powered = new Set<number>();
	for (const net of connectivity.nets) {
		if (net.isGround || net.pins.some((ref) => powers(ref.instance, ref.pin.name))) powered.add(reached(net.index));
	}
	for (const id of plugged.boards) {
		for (const [side, sign] of [
			['top', '+'],
			['top', '-'],
			['bottom', '+'],
			['bottom', '-']
		] as Array<[Side, Sign]>) {
			const rail = `${side} ${sign}`;
			const node = stripKey(id, rail);
			const inRail = occupants(node);
			// A leg or a jumper end alone in a rail is said as that. Otherwise the
			// rail matters when a part is on its net, in it or through a jumper.
			if (inRail.length < 2) continue;
			const net = board.holeNet.get(holeKey(id, railName(side, sign, 1)));
			if (net === undefined || powered.has(reached(net))) continue;
			if (!connectivity.nets[net]?.pins.some((ref) => ref.instance.id !== LOWERED_GROUND)) continue;
			mistakes.push({
				id: `rail:${node}`,
				message: 
					side === 'top'
						? later('The top {sign} rail is not connected to anything that powers it.', { sign })
						: later('The bottom {sign} rail is not connected to anything that powers it.', { sign }),
				strips: [node],
				marks: [],
				select: null
			});
		}
	}

	// A battery whose minus reaches 0 V through no part but itself.
	for (const { part, pins } of placed) {
		if (part.kind !== 'battery' || part.id === board.lowered.reference) continue;
		const minus = connectivity.netOfPin.get(pinKey(part.id, 'minus'));
		if (minus === undefined) continue;
		const find = reach(connectivity, board.lowered.schematic, part.id);
		const target = find(minus);
		if (connectivity.nets.some((net) => net.isGround && find(net.index) === target)) continue;
		mistakes.push({
			id: `ground:${part.id}`,
			message: later('{part} is not connected to 0 V.', { part: part.name }),
			strips: pins.get('minus')?.nodes ?? [],
			marks: [part.id],
			select: part.id
		});
	}

	return mistakes;
}

/**
 * What is a hole away from an end with nothing beside it, as a sentence: the
 * part in the strip next to it (`R1 is in c12.`), or a jumper's end, nearest
 * first. Null when nothing is.
 */
function besideHole(plugged: Plugged, end: { on: string; hole: string }, node: string): string | null {
	const at = holeOffset(end.hole);
	if (!at) return null;
	let best: { occupant: Occupant; distance: number } | null = null;
	for (const [dx, dy] of [
		[-PITCH, 0],
		[PITCH, 0],
		[0, -PITCH],
		[0, PITCH]
	]) {
		const hole = holeAtOffset({ x: at.x + dx, y: at.y + dy });
		const strip = hole && stripOf(hole);
		const next = strip && stripKey(end.on, strip);
		if (!next || next === node) continue;
		for (const occupant of plugged.occupants.get(next) ?? []) {
			const place = holeOffset(occupant.hole)!;
			// A leg before a jumper end at the same distance: a part is what a jumper is meant to reach.
			const distance = Math.hypot(place.x - at.x, place.y - at.y) + (occupant.kind === 'leg' ? 0 : 0.5);
			if (!best || distance < best.distance) best = { occupant, distance };
		}
	}
	if (!best) return null;
	const { occupant } = best;
	return occupant.kind === 'leg' 
		? later('{part} is in {hole}.', { part: occupant.part.name, hole: occupant.hole })
		: later('A jumper is in {hole}.', { hole: occupant.hole });
}

/** A voltage as a mistake says it: to a tenth of a volt, `5 V`, `0 V`. */
const volts = (value: number) => formatWithUnit(Math.round(value * 10) / 10 + 0, 'V', 3);

/** How far the short leg may be above the long one before the LED is taken to be in backwards. */
const REVERSED = 1;

/**
 * LEDs the wrong way round at the instant shown: the cathode above the anode
 * by more than a volt. `voltage` reads a net at that instant, or undefined
 * for one the run does not have.
 */
export function reversedLeds(
	schematic: Schematic,
	breadboard: Breadboard,
	board: CompiledBreadboard,
	voltage: (net: number) => number | undefined
): BoardMistake[] {
	const plugged = plug(schematic, breadboard);
	const { connectivity } = board.compiled;
	const mistakes: BoardMistake[] = [];
	for (const placement of breadboard.placements) {
		const part = plugged.instances.get(placement.part);
		if (part?.kind !== 'led') continue;
		const anode = connectivity.netOfPin.get(pinKey(part.id, 'anode'));
		const cathode = connectivity.netOfPin.get(pinKey(part.id, 'cathode'));
		if (anode === undefined || cathode === undefined || anode === cathode) continue;
		const high = voltage(cathode);
		const low = voltage(anode);
		if (high === undefined || low === undefined || !(high - low > REVERSED)) continue;
		const strips = [placement.legs.anode, placement.legs.cathode]
			.map((end) => end && nodeOf(plugged, end))
			.filter((node): node is string => !!node);
		mistakes.push({
			id: `reversed:${part.id}`,
			message: later(
				'{part} is the wrong way round: its long leg is at {anode} and its short leg at {cathode}.',
				{ part: part.name, anode: volts(low), cathode: volts(high) }
			),
			strips,
			marks: [part.id],
			select: part.id
		});
	}
	return mistakes;
}
