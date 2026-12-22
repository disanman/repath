/**
 * Building a circuit on a breadboard: which holes, and which jumpers.
 *
 * The app has no such thing, since there a person does it. What a hole is, how
 * far a leg bends and what a board joins are the app's to say, and it is asked:
 * every board made here is compiled by the app and compared with what was
 * wanted, so a slip in here is caught and never saved.
 *
 * It is greedy, and draws no lots: the same circuit gets the same board.
 */

import { parseHole, PITCH, stripOf, STRIPS, type Board } from '$lib/breadboard/board';
import { restingSteps } from '$lib/breadboard/edit';
import { footprintOf, socketsOf } from '$lib/breadboard/footprints';
import {
	compileBreadboard,
	holeKey,
	type Breadboard,
	type Jumper,
	type JumperColour,
	type LegEnd,
	type Placement
} from '$lib/breadboard/lower';
import { layTable } from '$lib/breadboard/table';
import { chipOf, type Instance, type Point, type Rotation } from '$lib/schematic/model';
import { pinKey } from '$lib/schematic/nets';
import { choices, type Fault } from './faults';
import { besides, bodyOf, misfit, ON_BOARD, readHole, spotOf, waysToSit, type Holes, type Rect, type Way } from './holes';
import type { JumperSpec } from './language';
import { asSchematic, GROUND, type Wired } from './wiring';

/** What was said about the board besides what is joined. */
export interface BoardAsk {
	/** Holes asked for, by part and leg. */
	holes: ReadonlyMap<string, Holes>;
	/** Every jumper there is to be. Left out, they are chosen here. */
	jumpers?: readonly JumperSpec[];
	/** The board as it stands, for a change to one: what need not move stays. `names` is of the parts, by id. */
	before?: { breadboard: Breadboard; names: ReadonlyMap<string, string> };
	/** Parts whose pins are being changed, which may have to move for it. */
	changed?: ReadonlySet<string>;
}

/** A hole of the board, `c12`, or a socket beside it, `U1.D13`. */
type End = string;

/** A net so far: strips and sockets that are one conductor, and the holes free in them. */
interface Piece {
	nodes: Set<string>;
	free: End[];
}

/** Legs in one strip before the rest of it is kept for jumpers. */
const LEGS_A_STRIP = 3;
const SIGNAL_COLOURS: readonly JumperColour[] = ['green', 'yellow', 'blue', 'orange', 'white'];
const STRIP_HOLES: ReadonlyMap<string, readonly string[]> = new Map(STRIPS.map((strip) => [strip.name, strip.holes]));

const isSocket = (end: End) => end.includes('.');
const isRail = (strip: string) => /^(top|bottom) /.test(strip);
const partOf = (pin: string) => pin.slice(0, pin.indexOf('.'));
const pinOf = (pin: string) => pin.slice(pin.indexOf('.') + 1);

class NoRoom extends Error {}

/** Lay a circuit out on a board. Faults are added to `faults`; null when there are any here. */
export function buildBoard(wired: Wired, ask: BoardAsk, faults: Fault[]): Breadboard | null {
	const before = faults.length;
	const bench = new Bench(wired, ask, faults);
	try {
		bench.build();
	} catch (cause) {
		if (!(cause instanceof NoRoom)) throw cause;
		faults.push({ code: 'no_room', message: cause.message });
	}
	return faults.length > before ? null : bench.board();
}

class Bench {
	private readonly instances: ReadonlyMap<string, Instance>;
	/** `R1.a` to the index of its net in `wired.nets`. */
	private readonly netOf = new Map<string, number>();
	/** What is in each hole and socket, as a fault says it. */
	private readonly taken = new Map<End, string>();
	/** The net each conductor is on, once something is in it. */
	private readonly carries = new Map<string, number>();
	private readonly legsIn = new Map<string, number>();
	private readonly bodies: Rect[] = [];
	private readonly placed = new Map<string, { legs: Record<string, End | LegEnd>; rotation: Rotation }>();
	private readonly jumpers: Array<{ from: End; to: End; colour: JumperColour } | Jumper> = [];
	/** Conductors that are one with another: a child to its parent. */
	private readonly joined = new Map<string, string>();
	private readonly sockets = new Map<End, Point>();
	private readonly base: Board;

	constructor(
		private readonly wired: Wired,
		private readonly ask: BoardAsk,
		private readonly faults: Fault[]
	) {
		this.instances = new Map(wired.instances.map((instance) => [instance.name, instance]));
		wired.nets.forEach((net, index) => net.pins.forEach((pin) => this.netOf.set(pin, index)));
		this.base = ask.before?.breadboard.boards[0] ?? { id: 'board', x: 0, y: 0, size: '830', rails: 'continuous' };
		const table = layTable(asSchematic(wired.instances), { boards: [this.base], placements: [], jumpers: [] });
		for (const instance of wired.instances) {
			for (const socket of socketsOf(instance)) {
				const at = table.holes.get(holeKey(instance.id, socket))!;
				this.sockets.set(`${instance.name}.${socket}`, {
					x: (at.x - this.base.x) / PITCH,
					y: (at.y - this.base.y) / PITCH
				});
			}
		}
	}

	build(): void {
		const { ask, faults } = this;
		const start = faults.length;
		for (const { name, kind } of this.instances.values()) {
			const legs = footprintOf(kind);
			if (!legs && !this.hasSockets(name)) {
				faults.push({
					code: 'not_on_board',
					at: `parts.${name}.type`,
					message: `${name} (${kind}) does not go on a breadboard. Use another part, or view schematic.`,
					valid: [...ON_BOARD]
				});
			} else if (!legs && ask.holes.has(name)) {
				faults.push({
					code: 'no_legs',
					at: `parts.${name}.holes`,
					message: `${name} sits beside the board and has no legs. A jumper goes in its sockets. Example: "${name}.D13".`
				});
			}
		}
		if (faults.length > start) return;

		// What was asked for first, then what is there and stays, then what may have to move.
		const legged = [...this.instances.values()].filter((instance) => footprintOf(instance.kind));
		const unsaid = legged.filter((instance) => !this.asked(instance));
		const mayMove = (instance: Instance) => (ask.changed?.has(instance.name) ? 1 : 0);
		const loose = unsaid.sort((a, b) => mayMove(a) - mayMove(b)).filter((instance) => !this.stays(instance));
		if (faults.length > start) return;

		if (ask.jumpers) {
			for (const { name, kind } of loose) {
				faults.push({
					code: 'holes_missing',
					at: `parts.${name}.holes`,
					message: `With jumpers given, every leg needs its hole. Say where ${name} is, or leave jumpers out.`,
					valid: footprintOf(kind)!.legs.map((leg) => leg.name)
				});
			}
			this.plugAsked(ask.jumpers);
			return;
		}
		this.keepJumpers();
		const batteries = loose.filter((instance) => instance.kind === 'battery');
		for (const instance of this.inOrder(loose.filter((i) => i.kind !== 'battery'))) this.settle(instance);
		this.layRails(batteries);
		for (const battery of batteries) this.plugLeads(battery);
		this.wired.nets.forEach((_, net) => this.connect(net));
	}

	private hasSockets(name: string): boolean {
		return socketsOf(this.instances.get(name)!).length > 0;
	}

	private legNet(instance: Instance, leg: { pin: string }): number {
		return this.netOf.get(`${instance.name}.${leg.pin}`)!;
	}

	// -- legs --------------------------------------------------------------------

	/** Put a part where the request says. False when it says nothing. */
	private asked(instance: Instance): boolean {
		const { name, kind } = instance;
		const given = this.ask.holes.get(name);
		if (!given || Object.keys(given).length === 0) return false;
		const footprint = footprintOf(kind)!;
		const at = `parts.${name}.holes`;
		const start = this.faults.length;
		const holes: Holes = {};
		const known = footprint.legs.map((leg) => leg.name);
		for (const [leg, text] of Object.entries(given)) {
			if (known.includes(leg)) {
				const hole = readHole(text, `${at}.${leg}`, this.faults);
				if (hole) holes[leg] = hole;
			} else {
				this.faults.push({ code: 'unknown_leg', at: `${at}.${leg}`, message: `${name} has no leg ${leg}.`, ...choices(leg, known) });
			}
		}
		if (this.faults.length > start) return true;

		const ways = waysToSit(footprint, holes);
		const whole = known.every((leg) => holes[leg]);
		// One leg fits somewhere, or there is no room. Two that do not are too far apart, or too near.
		if (ways.length === 0 && Object.keys(holes).length > 1) {
			this.faults.push({ code: 'bad_shape', at, message: misfit(name, footprint, holes) });
			return true;
		}
		const trouble = this.trouble(instance, holes);
		if (trouble) {
			const { leg, ...fault } = trouble;
			this.faults.push({ ...fault, at: `${at}.${leg}` });
			return true;
		}
		const way = whole ? ways[0] : this.best(instance, ways);
		if (way) this.put(instance, way);
		else {
			this.faults.push({
				code: 'no_room',
				at,
				message: `The other legs of ${name} fit nowhere from there. Move it, or leave its holes out.`
			});
		}
		return true;
	}

	/** Leave a part of the board being changed where it is, if it can stay. */
	private stays(instance: Instance): boolean {
		const { before, changed } = this.ask;
		const was = before?.breadboard.placements.find((p) => before.names.get(p.part) === instance.name);
		if (!was) return false;
		const holes: Holes = {};
		const air: Record<string, LegEnd> = {};
		const known = footprintOf(instance.kind)!.legs.map((leg) => leg.name);
		for (const [leg, end] of Object.entries(was.legs)) {
			// Another kind of part, under the old name.
			if (!known.includes(leg)) return false;
			if ('on' in end && end.on === this.base.id) holes[leg] = end.hole;
			else air[leg] = end;
		}
		const trouble = this.trouble(instance, holes);
		if (!trouble) {
			this.put(instance, { holes, rotation: was.rotation });
			Object.assign(this.placed.get(instance.name)!.legs, air);
			return true;
		}
		if (changed?.has(instance.name)) return false;
		this.faults.push({ code: trouble.code, at: `parts.${instance.name}`, message: trouble.message });
		return true;
	}

	/** Why these legs cannot go in these holes, or null. */
	private trouble(instance: Instance, holes: Holes): (Fault & { leg: string }) | null {
		const mine = new Map<string, { net: number; pin: string }>();
		const used = new Set<string>();
		for (const { name: leg, pin } of footprintOf(instance.kind)!.legs) {
			const hole = holes[leg];
			if (!hole) continue;
			const there = this.taken.get(hole) ?? (used.has(hole) ? 'another of its legs' : undefined);
			if (there) return { code: 'hole_taken', leg, message: `${hole} already has ${there} in it. One leg or jumper to a hole.` };
			used.add(hole);
			const strip = stripOf(hole)!;
			const net = this.legNet(instance, { pin });
			const own = mine.get(strip);
			const carried = own?.net ?? this.carried(strip);
			// With every jumper given, the board is as it is told, a wrong one included.
			if (!this.ask.jumpers && carried !== undefined && carried !== net) {
				return {
					code: 'strip_joins',
					leg,
					message: `${hole} is in the strip ${strip}, with ${own ? `${instance.name}.${own.pin}` : this.somethingIn(strip)}. That would join ${instance.name}.${pin} to another net.`
				};
			}
			mine.set(strip, { net, pin });
		}
		return null;
	}

	private somethingIn(strip: string): string {
		const hole = STRIP_HOLES.get(strip)!.find((h) => this.taken.has(h));
		return hole ? `${this.taken.get(hole)} in ${hole}` : 'another net';
	}

	private put(instance: Instance, { holes, rotation }: Way): void {
		const footprint = footprintOf(instance.kind)!;
		const byPin = new Map<string, string>();
		for (const leg of footprint.legs) {
			const hole = holes[leg.name];
			if (!hole) continue;
			this.taken.set(hole, `the leg ${leg.name} of ${instance.name}`);
			const strip = stripOf(hole)!;
			this.carries.set(strip, this.legNet(instance, leg));
			this.legsIn.set(strip, (this.legsIn.get(strip) ?? 0) + 1);
			// Two legs of one pin are joined inside the part.
			const twin = byPin.get(leg.pin);
			if (twin) this.join(twin, strip);
			byPin.set(leg.pin, strip);
		}
		// A battery is beside the board: only its leads are on it.
		if (instance.kind !== 'battery' && Object.keys(holes).length > 0) this.bodies.push(bodyOf(footprint, Object.values(holes)));
		this.placed.set(instance.name, { legs: { ...holes }, rotation });
	}

	/** Parts along the current: from what feeds them, each after the one it hangs from. */
	private inOrder(parts: readonly Instance[]): Instance[] {
		const netsOf = (part: Instance) => footprintOf(part.kind)!.legs.map((leg) => this.legNet(part, leg));
		const fed = (net: number) => this.powers(net) || this.wired.nets[net].pins.some((pin) => this.sockets.has(pin));
		const order = new Set<Instance>();
		const visit = (part: Instance): void => {
			if (order.has(part)) return;
			order.add(part);
			for (const net of netsOf(part)) {
				if (!this.hasRail(net)) parts.filter((next) => netsOf(next).includes(net)).forEach(visit);
			}
		};
		parts.filter((part) => netsOf(part).some((net) => fed(net) && this.wired.nets[net].name !== GROUND)).forEach(visit);
		parts.forEach(visit);
		return [...order];
	}

	private settle(instance: Instance): void {
		const best = this.best(instance, waysToSit(footprintOf(instance.kind)!, {}));
		if (!best) throw new NoRoom(`There is no room on the board for ${instance.name}.`);
		this.put(instance, best);
	}

	private best(instance: Instance, ways: readonly Way[]): Way | null {
		let best: Way | null = null;
		let least = Infinity;
		for (const way of ways) {
			const cost = this.cost(instance, way.holes, least);
			if (cost < least) [best, least] = [way, cost];
		}
		return best;
	}

	/** How far from good a place is: the jumpers it will need, then how it looks. Infinite where it cannot be. */
	private cost(instance: Instance, holes: Holes, enough: number): number {
		const footprint = footprintOf(instance.kind)!;
		const ends = Object.values(holes);
		const body = bodyOf(footprint, ends);
		// To the left, near the Uno, with room for a jumper to come in.
		let cost = body.left * 0.1 + (body.left < 3 ? 1 : 0);
		if (footprint.shape.kind === 'flexible') {
			const [, usual] = restingSteps(instance.kind)!;
			const span = Math.hypot(body.right - body.left, body.bottom - body.top);
			cost += Math.abs(span - Math.hypot(usual.col, usual.row)) * 0.25;
			// The middle row of a strip, with a hole for a jumper on each side.
			cost += Math.abs(body.top - 5) * 0.12;
		} else if (new Set(ends.map((hole) => stripOf(hole)!)).size < ends.length) {
			// A button lies across the channel. On one side of it, its legs share strips.
			cost += 3;
		}
		if (cost >= enough || this.trouble(instance, holes)) return Infinity;

		const mine = new Set(ends.map((hole) => stripOf(hole)!));
		for (const leg of footprint.legs) {
			const hole = holes[leg.name];
			const strip = stripOf(hole)!;
			const net = this.legNet(instance, leg);
			if (this.carried(strip) !== undefined) {
				if (!isRail(strip) && (this.legsIn.get(strip) ?? 0) >= LEGS_A_STRIP) return Infinity;
				continue;
			}
			// A strip more for a net that has one is a jumper more. To a rail it is short, and out of the way.
			if (this.stripsOn(net).length > 0) cost += this.hasRail(net) ? 1.5 : 4;
			for (const beside of besides(hole)) {
				const other = this.carried(beside);
				if (!mine.has(beside) && other !== undefined && other !== net) cost += 0.6;
			}
		}
		for (const other of this.bodies) {
			if (body.left >= other.right || other.left >= body.right) continue;
			if (body.top <= other.bottom && other.top <= body.bottom) return Infinity;
			// Its name is written under it.
			if (body.top <= other.bottom + 2 && other.top <= body.bottom + 2) cost += 0.7;
		}
		// Nothing plugged in under it.
		for (const end of this.taken.keys()) {
			if (isSocket(end)) continue;
			const p = spotOf(end);
			if (p.x > body.left && p.x < body.right && p.y >= body.top && p.y <= body.bottom) return Infinity;
		}
		return cost;
	}

	// -- conductors ----------------------------------------------------------------

	private root(node: string): string {
		let at = node;
		while (this.joined.has(at)) at = this.joined.get(at)!;
		return at;
	}

	private join(a: string, b: string): void {
		const net = this.carried(a) ?? this.carried(b);
		const [x, y] = [this.root(a), this.root(b)];
		if (x !== y) this.joined.set(y, x);
		if (net !== undefined) this.carries.set(x, net);
	}

	/** The net a strip or a group of sockets is on, by itself or through what it is joined to. */
	private carried(node: string): number | undefined {
		return this.carries.get(node) ?? this.carries.get(this.root(node));
	}

	/** The conductor an end is in: a strip, or the sockets that are one inside the Uno. */
	private nodeOf(end: End): string {
		if (!isSocket(end)) return stripOf(end)!;
		const same = chipOf(this.instances.get(partOf(end))!.kind)?.joined?.find((list) => list.includes(pinOf(end)));
		return `${partOf(end)}.${same?.[0] ?? pinOf(end)}`;
	}

	private netAt(end: End): number | undefined {
		return isSocket(end) ? this.netOf.get(end) : this.carried(stripOf(end)!);
	}

	private stripsOn(net: number): string[] {
		return [...STRIP_HOLES.keys()].filter((strip) => this.carried(strip) === net);
	}

	private pieces(net: number): Piece[] {
		const byRoot = new Map<string, Piece>();
		const add = (node: string, holes: readonly End[]) => {
			const root = this.root(node);
			if (!byRoot.has(root)) byRoot.set(root, { nodes: new Set(), free: [] });
			const piece = byRoot.get(root)!;
			piece.nodes.add(node);
			piece.free.push(...holes.filter((hole) => !this.taken.has(hole)));
		};
		for (const strip of this.stripsOn(net)) add(strip, STRIP_HOLES.get(strip)!);
		for (const pin of this.wired.nets[net].pins) if (this.sockets.has(pin)) add(this.nodeOf(pin), [pin]);
		return [...byRoot.values()];
	}

	/** Whether a net is one a red rail is for: a supply of the Uno, or the plus of a battery. */
	private powers(net: number): boolean {
		return this.wired.nets[net].pins.some((pin) => {
			const { kind } = this.instances.get(partOf(pin))!;
			return pinOf(pin) in (chipOf(kind)?.power?.rails ?? {}) || (kind === 'battery' && pinOf(pin) === 'plus');
		});
	}

	private hasRail(net: number): boolean {
		return this.wired.nets[net].name === GROUND || this.powers(net);
	}

	// -- rails, leads and jumpers ----------------------------------------------------

	/** Give 0 V and the supply a rail each, where more than two things hang from them. */
	private layRails(batteries: readonly Instance[]): void {
		const strips = [...this.legsIn.keys()];
		const upper = strips.filter((strip) => strip.endsWith('f-j')).length * 2 >= strips.length;
		this.wired.nets.forEach((net, index) => {
			const ground = net.name === GROUND;
			if (net.pins.length < 2 || !this.hasRail(index)) return;
			const leads = net.pins.filter((pin) => batteries.some((battery) => battery.name === partOf(pin))).length;
			const pieces = this.pieces(index);
			if (pieces.length + leads < 3 || this.stripsOn(index).some(isRail)) return;
			const rail = (upper ? ['top', 'bottom'] : ['bottom', 'top'])
				.map((side) => `${side} ${ground ? '-' : '+'}`)
				.find((strip) => this.carried(strip) === undefined);
			if (rail) this.carries.set(rail, index);
		});
	}

	/** Plug a battery's two leads in, each on the net it is on. */
	private plugLeads(battery: Instance): void {
		const holes: Holes = {};
		for (const leg of footprintOf(battery.kind)!.legs) {
			const net = this.legNet(battery, leg);
			const free = this.pieces(net)
				.flatMap((piece) => piece.free)
				.filter((end) => !isSocket(end) && !Object.values(holes).includes(end));
			// A rail before a strip: that is what it is for, and it has the room.
			holes[leg.name] = free.find((end) => isRail(stripOf(end)!)) ?? free.at(-1) ?? this.freshHole(null);
			this.carries.set(stripOf(holes[leg.name])!, net);
		}
		this.put(battery, { holes, rotation: 0 });
	}

	/** The middle hole of a strip with nothing in it, nearest to `near`. */
	private freshHole(near: Point | null): string {
		const from = near ?? { x: 4, y: 5 };
		let best: string | null = null;
		let least = Infinity;
		for (const [strip, holes] of STRIP_HOLES) {
			if (isRail(strip) || this.carried(strip) !== undefined) continue;
			if (holes.some((hole) => this.taken.has(hole) || this.covered(hole))) continue;
			const p = spotOf(holes[2]);
			const crowd = besides(holes[2]).filter((beside) => this.carried(beside) !== undefined).length;
			const away = Math.hypot(p.x - from.x, p.y - from.y) + crowd * 2;
			if (away < least) [best, least] = [holes[2], away];
		}
		if (best === null) throw new NoRoom('Every strip of the board is in use.');
		return best;
	}

	private covered(hole: string): boolean {
		const p = spotOf(hole);
		return this.bodies.some((b) => p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom);
	}

	/** Add the jumpers that make a net one conductor, short ones first. */
	private connect(net: number): void {
		if (this.wired.nets[net].pins.length < 2) return;
		let pieces = this.pieces(net);
		const full = pieces.length > 1 && pieces.find((piece) => piece.free.length === 0);
		if (full) throw new NoRoom(`Every hole of ${[...full.nodes].join(' and ')} is taken, so no jumper reaches it.`);
		// A jumper takes two holes, and there is one fewer of them than pieces. A spare strip brings five.
		while (pieces.reduce((sum, piece) => sum + piece.free.length, 0) < 2 * (pieces.length - 1)) {
			const [near] = pieces.flatMap((piece) => piece.free);
			this.carries.set(stripOf(this.freshHole(this.pointOf(near)))!, net);
			pieces = this.pieces(net);
		}
		if (pieces.length < 2) return;

		// The roomiest first, so that a hole is always left for the next.
		pieces.sort((a, b) => b.free.length - a.free.length);
		const colour = this.colourOf(net);
		const reached = [...pieces[0].free];
		for (const piece of pieces.slice(1)) {
			let best: [End, End] = [reached[0], piece.free[0]];
			let least = Infinity;
			// From the rail, where there is one with room: that is where one looks for it.
			const rail = reached.filter((end) => !isSocket(end) && isRail(stripOf(end)!));
			for (const to of piece.free) {
				for (const from of rail.length > 0 ? rail : reached) {
					const [p, q] = [this.pointOf(from), this.pointOf(to)];
					let away = Math.hypot(p.x - q.x, p.y - q.y);
					for (const end of [from, to]) if (!isSocket(end) && this.covered(end)) away += 20;
					if (away < least) [best, least] = [[from, to], away];
				}
			}
			const [from, to] = best;
			this.plug(from, to, colour);
			reached.splice(reached.indexOf(from), 1);
			reached.push(...piece.free.filter((end) => end !== to));
		}
	}

	private pointOf(end: End): Point {
		return isSocket(end) ? this.sockets.get(end)! : spotOf(end);
	}

	private plug(from: End, to: End, colour: JumperColour): void {
		for (const end of [from, to]) this.taken.set(end, 'a jumper');
		this.jumpers.push({ from, to, colour });
		this.join(this.nodeOf(from), this.nodeOf(to));
	}

	private colourOf(net: number | undefined): JumperColour {
		if (net === undefined) return 'white';
		if (this.wired.nets[net].name === GROUND) return 'black';
		if (this.powers(net)) return 'red';
		const signals = this.wired.nets.filter(
			({ name, pins }, index) => index < net && pins.length > 1 && name !== GROUND && !this.powers(index)
		);
		return SIGNAL_COLOURS[signals.length % SIGNAL_COLOURS.length];
	}

	/** Exactly the jumpers asked for. */
	private plugAsked(jumpers: readonly JumperSpec[]): void {
		jumpers.forEach((jumper, i) => {
			const from = this.readEnd(jumper.from, `jumpers.${i}.from`);
			const to = this.readEnd(jumper.to, `jumpers.${i}.to`);
			if (from === null || to === null) return;
			this.plug(from, to, jumper.colour ?? this.colourOf(this.netAt(from) ?? this.netAt(to)));
		});
	}

	private readEnd(text: string, at: string): End | null {
		const end = text.includes('.') ? this.readSocket(text, at) : readHole(text, at, this.faults);
		if (end === null) return null;
		const there = this.taken.get(end);
		if (there) {
			this.faults.push({ code: 'hole_taken', at, message: `${end} already has ${there} in it. One leg or jumper to a hole.` });
			return null;
		}
		this.taken.set(end, 'a jumper');
		return end;
	}

	private readSocket(text: string, at: string): End | null {
		const [name, socket] = [partOf(text).trim(), pinOf(text).trim()];
		if (this.sockets.has(`${name}.${socket}`)) return `${name}.${socket}`;
		const boards = [...this.instances.keys()].filter((other) => this.hasSockets(other));
		if (!boards.includes(name)) {
			this.faults.push({
				code: 'unknown_hole',
				at,
				message: `${name} has no sockets. A jumper goes in a hole, "c12", or in a socket of an Uno, "U1.D13".`,
				...choices(name, boards)
			});
			return null;
		}
		const { valid, did_you_mean } = choices(socket, socketsOf(this.instances.get(name)!));
		this.faults.push({
			code: 'unknown_hole',
			at,
			message: `${name} has no socket ${socket}.`,
			...(valid ? { valid: valid.map((other) => `${name}.${other}`) } : {}),
			...(did_you_mean ? { did_you_mean: `${name}.${did_you_mean}` } : {})
		});
		return null;
	}

	/** Keep the jumpers of the board being changed that still join only what is to be joined. */
	private keepJumpers(): void {
		const { before } = this.ask;
		if (!before) return;
		const { placements, jumpers } = before.breadboard;
		/** An end as it is named here, or null for one in the air or on a part that is gone. */
		const nameOf = (end: LegEnd): End | null => {
			if (!('on' in end)) return null;
			return end.on === this.base.id ? end.hole : `${before.names.get(end.on)}.${end.hole}`;
		};
		const strips = (ends: readonly LegEnd[]) =>
			ends.map(nameOf).flatMap((end) => (end !== null && !isSocket(end) ? [stripOf(end)!] : []));
		const hadLegs = new Set(placements.flatMap((p) => strips(Object.values(p.legs))));
		const meets = (list: readonly Jumper[], one: Jumper, strip: string) =>
			list.some((other) => other !== one && strips([other.from, other.to]).includes(strip));

		let kept = jumpers.filter(({ from, to }) =>
			[from, to].every((end) => {
				const name = nameOf(end);
				return name === null ? !('on' in end) : !this.taken.has(name) && (!isSocket(name) || this.sockets.has(name));
			})
		);
		// One whose leg is gone leads nowhere now. One that never led anywhere is somebody's own business.
		for (let last = -1; last !== kept.length; ) {
			last = kept.length;
			const list = kept;
			const stray = list.find((jumper) =>
				strips([jumper.from, jumper.to]).some(
					(strip) =>
						(hadLegs.has(strip) || meets(jumpers, jumper, strip)) &&
						!this.legsIn.has(strip) &&
						!meets(list, jumper, strip)
				)
			);
			kept = list.filter((jumper) => jumper !== stray);
		}
		for (const jumper of kept) {
			const [from, to] = [nameOf(jumper.from), nameOf(jumper.to)];
			if (from !== null && to !== null) {
				const [a, b] = [this.netAt(from), this.netAt(to)];
				if (a !== undefined && b !== undefined && a !== b) continue;
				this.join(this.nodeOf(from), this.nodeOf(to));
				const net = a ?? b;
				if (net !== undefined) this.carries.set(this.root(this.nodeOf(from)), net);
			}
			for (const end of [from, to]) if (end !== null) this.taken.set(end, 'a jumper');
			this.jumpers.push(jumper);
		}
	}

	// -- out -------------------------------------------------------------------------

	board(): Breadboard {
		const { before } = this.ask;
		const idOf = (name: string) => this.instances.get(name)!.id;
		const endOf = (at: End | LegEnd): LegEnd => {
			if (typeof at !== 'string') return at;
			return isSocket(at) ? { on: idOf(partOf(at)), hole: pinOf(at) } : { on: this.base.id, hole: at };
		};
		// Without an Uno, 0 V is the minus of the first battery: the one that is on GND goes first.
		const rank = (name: string) => {
			const net = this.netOf.get(`${name}.minus`);
			return this.instances.get(name)!.kind === 'battery' && net !== undefined && this.wired.nets[net].name === GROUND ? 0 : 1;
		};
		const placements = [...this.instances.values()]
			.filter(({ name }) => this.placed.has(name))
			.sort((a, b) => rank(a.name) - rank(b.name))
			.map(({ id, name, kind }): Placement => {
				const { legs, rotation } = this.placed.get(name)!;
				const known = footprintOf(kind)!.legs.map((leg) => leg.name).filter((leg) => legs[leg] !== undefined);
				return { part: id, legs: Object.fromEntries(known.map((leg) => [leg, endOf(legs[leg])])), rotation };
			});
		const used = new Set(before?.breadboard.jumpers.map((jumper) => jumper.id));
		let serial = 0;
		const freshId = () => {
			do serial++;
			while (used.has(`jumper-${serial}`));
			return `jumper-${serial}`;
		};
		const today = (at: LegEnd): LegEnd => {
			const name = 'on' in at ? before?.names.get(at.on) : undefined;
			return name !== undefined && 'on' in at ? { on: idOf(name), hole: at.hole } : at;
		};
		return {
			boards: [this.base],
			placements,
			jumpers: this.jumpers.map((jumper): Jumper =>
				'id' in jumper
					? { ...jumper, from: today(jumper.from), to: today(jumper.to) }
					: { id: freshId(), from: endOf(jumper.from), to: endOf(jumper.to), colour: jumper.colour }
			)
		};
	}
}

/**
 * Hold a board to what was asked for, by what the app says it joins. `given` are
 * the pins the request put on something. The others may be on anything, since
 * with the jumpers given too, the board speaks for itself.
 */
export function boardFaults(wired: Wired, breadboard: Breadboard, given: ReadonlySet<string>): Fault[] {
	const { connectivity } = compileBreadboard(asSchematic(wired.instances), breadboard).compiled;
	const ids = new Map(wired.instances.map(({ name, id }) => [name, id]));
	const on = (pin: string): string => {
		const net = connectivity.netOfPin.get(pinKey(ids.get(partOf(pin))!, pinOf(pin)));
		if (net === undefined) return pin;
		// 0 V is one net, in however many pieces.
		return connectivity.nets.find(({ index }) => index === net)?.isGround ? GROUND : String(net);
	};
	const faults: Fault[] = [];
	const first = new Map<string, { pin: string; net: number }>();
	wired.nets.forEach((net, index) => {
		const pins = net.pins.filter((pin) => given.has(pin));
		for (const pin of pins) {
			const at = `parts.${partOf(pin)}.pins.${pinOf(pin)}`;
			const wanted = net.name === GROUND ? GROUND : on(pins[0]);
			if (on(pin) !== wanted) {
				faults.push({ code: 'not_joined', at, message: `The board does not join ${pin} to ${net.name === GROUND ? GROUND : pins[0]}.` });
				continue;
			}
			const other = first.get(on(pin));
			if (other && other.net !== index) {
				faults.push({ code: 'joined', at, message: `The board joins ${pin} and ${other.pin}, which are on different nets.` });
			} else first.set(on(pin), { pin, net: index });
		}
	});
	return faults;
}
