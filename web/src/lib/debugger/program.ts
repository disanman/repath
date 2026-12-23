// A compiled sketch as a debugger sees it: which line every instruction is on, in
// which copy of which function, and from that where to stop for a breakpoint and
// where a step ends. How and why is in docs/design/debugger.md.

import { AT, TAG, type Debug, type Die, type Row, numberOf, origin, rangesOf, readDebug, sections, textOf } from './elf';
import { type Instruction, decode, shape } from './flash';
import { type Assignment, Source } from './source';
import { type Activation, type Snapshot, Unwinder } from './unwind';

/** The name the sketch is compiled under: see `prepareArduinoSketch`. */
const SKETCH = 'sketch.ino';

/** A function as compiled: on its own, or a copy of it inlined into another. */
export interface Copy {
	die: Die;
	/** The entry that describes the function itself: its name, its variables. */
	of: Die;
	name: string;
	/** Whether it is one of the sketch's. */
	sketch: boolean;
	parent: Copy | null;
	children: Copy[];
	ranges: [number, number][];
	/** The line of the sketch it is called on, for an inlined copy. */
	callLine: number;
	routine: Routine;
}

/** A function with an address of its own, and everything inlined into it. */
interface Routine {
	from: number;
	to: number;
	root: Copy;
	/** By byte address. */
	spots: Map<number, Spot>;
}

/** An instruction. */
interface Spot extends Instruction {
	address: number;
	/** The sketch's functions it is part of, outermost first, and the line each is on; 0 for none. */
	path: Copy[];
	lines: number[];
}

/** An address a line is stopped before. */
export interface Stop {
	address: number;
	line: number;
	copy: Copy;
	/** The start of a function, before it has made room for itself: a step goes on past it. */
	heading: boolean;
}

/** A function in the call stack. */
export interface Frame {
	name: string;
	/** 0 for a function that is not the sketch's. */
	line: number;
	copy: Copy | null;
	/** What is running it, and which of the copies there this is. */
	activation: Activation;
	depth: number;
	interrupt: boolean;
}

/** Where a step ends: word addresses, each with the lowest stack pointer to stop with. */
export interface Target {
	address: number;
	floor: number;
	copy: Copy | null;
}

export type StepKind = 'over' | 'into' | 'out';

const VECTORS = [
	'INT0', 'INT1', 'PCINT0', 'PCINT1', 'PCINT2', 'WDT', 'TIMER2_COMPA', 'TIMER2_COMPB', 'TIMER2_OVF', 'TIMER1_CAPT',
	'TIMER1_COMPA', 'TIMER1_COMPB', 'TIMER1_OVF', 'TIMER0_COMPA', 'TIMER0_COMPB', 'TIMER0_OVF', 'SPI_STC', 'USART_RX',
	'USART_UDRE', 'USART_TX', 'ADC', 'EE_READY', 'ANALOG_COMP', 'TWI', 'SPM_READY'
];

export class Program {
	readonly debug: Debug;
	readonly source: Source;
	/** The program, from byte address 0. */
	readonly flash: Uint8Array;
	readonly unwinder: Unwinder;
	private routines: Routine[] = [];
	/** Where each line of the sketch is stopped at, by line. */
	private stops = new Map<number, Stop[]>();
	/** The lines each function of the sketch takes up. */
	private functions: { die: Die; from: number; to: number }[] = [];

	constructor(elf: Uint8Array, sketch: string) {
		this.debug = readDebug(elf);
		this.source = new Source(sketch);
		this.flash = sections(elf).get('.text')?.bytes ?? new Uint8Array();
		this.unwinder = new Unwinder(this.debug.section('.debug_frame'), this.flash);
		const dies = [...this.debug.dies.values()];
		for (const die of dies) {
			if (die.tag !== TAG.subprogram || origin(this.debug, die) !== die || !this.inSketch(die, AT.declFile)) continue;
			const line = numberOf(die, AT.declLine) ?? 0;
			const [from, to] = this.source.functionLines(line);
			if (to > from || rangesOf(this.debug, die).length || die.children.length) this.functions.push({ die, from, to });
		}
		const rows = lineRows(this.debug);
		for (const die of dies) {
			if (die.tag === TAG.subprogram && rangesOf(this.debug, die).length) this.routines.push(this.readRoutine(die, rows));
		}
		const all = this.routines.flatMap((routine) => this.readStops(routine));
		for (const stop of all.sort((a, b) => a.address - b.address)) {
			this.stops.set(stop.line, [...(this.stops.get(stop.line) ?? []), stop]);
		}
	}

	/** Whether an entry's file, named by `attribute`, is the sketch. */
	inSketch(die: Die, attribute: number): boolean {
		return die.unit.files[numberOf(die, attribute) ?? 0] === SKETCH;
	}

	// -- Lines ---------------------------------------------------------------

	/** Where `line` is stopped at; nothing for a line with no code of its own. */
	stopsOn(line: number): readonly Stop[] {
		return this.stops.get(line) ?? [];
	}

	/**
	 * The line a breakpoint asked for on `line` goes on: that one, or the next in the
	 * same function with code. 0 where there is none.
	 */
	breakable(line: number): number {
		if (this.stops.has(line)) return line;
		const inside = this.functionAt(line);
		for (let next = line + 1; inside && next <= inside.to; next++) if (this.stops.has(next)) return next;
		return 0;
	}

	/** The function whose text `line` is in. */
	functionAt(line: number) {
		return this.functions.find((f) => line >= f.from && line <= f.to);
	}

	// -- Reading -------------------------------------------------------------

	private readRoutine(die: Die, rows: Row[]): Routine {
		const ranges = rangesOf(this.debug, die);
		const routine = {
			from: Math.min(...ranges.map(([from]) => from)),
			to: Math.max(...ranges.map(([, to]) => to)),
			spots: new Map()
		} as Routine;
		const read = (die: Die, parent: Copy | null): Copy => {
			const of = origin(this.debug, die);
			const copy: Copy = {
				die,
				of,
				name: readable(textOf(of, AT.name) ?? '?'),
				sketch: this.inSketch(of, AT.declFile),
				parent,
				children: [],
				ranges: rangesOf(this.debug, die),
				callLine: this.inSketch(die, AT.callFile) ? (numberOf(die, AT.callLine) ?? 0) : 0,
				routine
			};
			// Copies inlined inside a block are the function's all the same.
			const inner = (die: Die): Die[] =>
				die.children.flatMap((child) => (child.tag === TAG.block ? inner(child) : child.tag === TAG.inlined ? [child] : []));
			copy.children = inner(die).map((child) => read(child, copy));
			return copy;
		};
		routine.root = read(die, null);

		for (let at = routine.from; at < routine.to; ) {
			const spot = { address: at, ...decode(this.flash, at, routine.from, routine.to), path: [], lines: [] } as Spot;
			this.place(spot, routine.root, rowAt(rows, at));
			routine.spots.set(at, spot);
			at += spot.size;
		}
		return routine;
	}

	/** Which functions of the sketch an instruction is in, and on which line of each. */
	private place(spot: Spot, root: Copy, row: Row | undefined) {
		let chain = [root];
		for (let inner: Copy | undefined = root; inner; ) {
			inner = inner.children.find((c) => c.ranges.some(([from, to]) => spot.address >= from && spot.address < to));
			if (inner) chain.push(inner);
		}
		const line = row?.file === SKETCH ? row.line : 0;
		const owner = line ? this.functionAt(line) : undefined;
		if (owner && chain.at(-1)!.of !== owner.die) {
			// The line table and the inlining disagree: some instructions of an inlined
			// function are left out of its ranges. The line is the one to believe, and
			// says which function it is in; the copy is the nearest one.
			const outer = chain.findLastIndex((copy) => copy.of === owner.die);
			// A line from before the call was reached is only the last one there was: the
			// function called is of a library that says nothing of its own.
			const called = chain[outer + 1]?.ranges.find(([from, to]) => spot.address >= from && spot.address < to);
			if (outer >= 0) chain = called && row!.address < called[0] ? chain : chain.slice(0, outer + 1);
			else {
				const near = within(root)
					.filter((copy) => copy.of === owner.die && copy.ranges.length)
					.map((copy) => ({ copy, distance: distance(copy.ranges, spot.address) }))
					.sort((a, b) => a.distance - b.distance)[0]?.copy;
				if (near) for (chain = [near]; chain[0].parent; ) chain.unshift(chain[0].parent);
			}
		}
		chain.forEach((copy, k) => {
			if (!copy.sketch) return;
			spot.path.push(copy);
			const next = chain[k + 1];
			spot.lines.push(next ? next.callLine : this.functionAt(line)?.die === copy.of ? line : 0);
		});
	}

	/**
	 * The addresses to stop at in a routine. Each stretch of instructions on one line
	 * in one copy of a function starts with one; those that a line does not need are
	 * then taken out, so that one pass over a line is one stop.
	 */
	private readStops(routine: Routine): Stop[] {
		const spots = [...routine.spots.values()];
		const from = new Map<number, number[]>();
		const before = (spot: Spot) => spots[spots.indexOf(spot) - 1].address;
		for (const spot of spots) for (const next of spot.next) from.set(next, [...(from.get(next) ?? []), spot.address]);

		const lineIn = (address: number, copy: Copy) => {
			const spot = routine.spots.get(address);
			return spot?.lines[spot.path.indexOf(copy)] ?? 0;
		};
		// Code of no line belongs to the one before it.
		const last = new Map<Copy, number>();
		for (const spot of spots) {
			spot.path.forEach((copy, depth) => {
				spot.lines[depth] ||= last.get(copy) === spot.address ? lineIn(before(spot), copy) : 0;
				last.set(copy, spot.address + spot.size);
			});
		}

		const groups = new Map<Copy, Map<number, Stop[]>>();
		const running = new Map<Copy, { line: number; end: number }>();
		for (const spot of spots) {
			spot.path.forEach((copy, depth) => {
				const line = spot.lines[depth];
				if (!line) return;
				const run = running.get(copy);
				// A loop comes back into the middle of its heading, whose first instructions
				// are done once, before it. A loop within a line is one pass over it.
				const entered = this.source.loops(line) && from.get(spot.address)?.some((a) => lineIn(a, copy) !== line);
				if (run?.end === spot.address && run.line === line && !entered) {
					run.end += spot.size;
					return;
				}
				running.set(copy, { line, end: spot.address + spot.size });
				const lines = groups.get(copy) ?? groups.set(copy, new Map()).get(copy)!;
				const stop = { address: spot.address, line, copy, heading: false };
				lines.set(line, [...(lines.get(line) ?? []), stop]);
			});
		}
		const kept: Stop[] = [];
		for (const [copy, lines] of groups) {
			for (const [line, stops] of lines) {
				const needed = this.needed(routine, copy, line, stops);
				const heading = !copy.parent && lines.size > 1 && line === numberOf(copy.of, AT.declLine);
				kept.push(...needed.map((stop) => ({ ...stop, heading: heading && stop.address === routine.from })));
			}
		}
		return kept;
	}

	private needed(routine: Routine, copy: Copy, line: number, stops: Stop[]): Stop[] {
		const kept = new Set(stops.map((s) => s.address));
		const copies = new Set(stops.map((s) => s.address).filter((address) => this.repeats(routine, copy, address, kept)));
		const drop = (redundant: (address: number, others: Set<number>) => boolean) => {
			for (const { address } of [...stops].reverse()) {
				if (kept.size > 1 && !copies.has(address) && redundant(address, new Set([...kept].filter((a) => a !== address)))) {
					kept.delete(address);
				}
			}
		};
		drop((address, others) => this.prepares(routine, copy, line, address, others));
		drop((address, others) => this.finishes(routine, copy, line, address, others));
		// Every way here, from the start and from itself, goes through another stop of
		// the line: it is the rest of a line that has been stopped at.
		drop(
			(address, others) =>
				!this.reaches(routine, [routine.from], address, others) &&
				!this.reaches(routine, this.after(routine, routine.spots.get(address)!), address, others)
		);
		return stops.filter((s) => kept.has(s.address));
	}

	/**
	 * Whether a stop is in one of several copies of the same code: a loop written out,
	 * pass after pass, where each is a pass over its lines.
	 */
	private repeats(routine: Routine, copy: Copy, address: number, all: Set<number>): boolean {
		const spots = [...routine.spots.values()];
		const at = spots.findIndex((spot) => spot.address === address);
		const kind = (k: number) => {
			const spot = spots[k];
			const op = spot && this.flash[spot.address] | (this.flash[spot.address + 1] << 8);
			return spot && shape(op) * 0x10000 + (spot.lines[spot.path.indexOf(copy)] ?? 0);
		};
		return [...all].some((other) => {
			const away = at - spots.findIndex((spot) => spot.address === other);
			const pass = Math.abs(away);
			let [from, to] = [at, at];
			while (from > at - pass && kind(from - 1) === kind(from - 1 - away)) from--;
			while (to < from + pass && kind(to) === kind(to - away)) to++;
			return pass > 1 && to - from >= pass;
		});
	}

	private after(routine: Routine, spot: Spot): number[] {
		// A table can lead to any instruction there is.
		return spot.anywhere || (spot.leaves !== undefined && !this.isRoutine(spot.leaves))
			? [...routine.spots.keys()]
			: spot.next;
	}

	private isRoutine(address: number) {
		return [...this.debug.dies.values()].some((die) => die.tag === TAG.subprogram && numberOf(die, AT.lowPc) === address);
	}

	private reaches(routine: Routine, from: number[], to: number, avoiding: Set<number>): boolean {
		const seen = new Set<number>();
		const queue = [...from];
		while (queue.length) {
			const at = queue.pop()!;
			if (at === to && !avoiding.has(at)) return true;
			if (seen.has(at) || avoiding.has(at)) continue;
			seen.add(at);
			const spot = routine.spots.get(at);
			if (spot) queue.push(...this.after(routine, spot));
		}
		return false;
	}

	/**
	 * Whether a stop only gets registers ready for another of the same line: a constant
	 * the compiler loads once, before the loop the line is in. The heading of a loop is
	 * stopped at before its first pass all the same.
	 */
	private prepares(routine: Routine, copy: Copy, line: number, address: number, others: Set<number>): boolean {
		if (this.source.loops(line)) return false;
		let at = address;
		for (;;) {
			const spot = routine.spots.get(at);
			if (!spot || spot.lines[spot.path.indexOf(copy)] !== line || others.has(at)) break;
			if (spot.call || spot.stores !== undefined || spot.next.length !== 1) return false;
			at = spot.next[0];
		}
		// Once past it, there is no way back to it, and none out but through another.
		const seen = new Set<number>();
		const queue = [at];
		while (queue.length) {
			const at = queue.pop()!;
			if (seen.has(at) || others.has(at)) continue;
			seen.add(at);
			const spot = routine.spots.get(at);
			if (!spot || at === address || spot.anywhere || !spot.next.length) return false;
			queue.push(...spot.next);
		}
		return true;
	}

	/**
	 * Whether a stop is the last part of a line begun at another of its stops. The
	 * compiler lets two lines that end alike share their end, and gives it to one.
	 */
	private finishes(routine: Routine, copy: Copy, line: number, address: number, others: Set<number>): boolean {
		if (this.source.loops(line)) return false;
		return [...others].some((other) => {
			const seen = new Set<number>();
			const queue = [other];
			while (queue.length) {
				const at = queue.pop()!;
				if (at === address) return true;
				const spot = routine.spots.get(at);
				if (!spot || seen.has(at) || spot.lines[spot.path.indexOf(copy)] !== line) continue;
				seen.add(at);
				queue.push(...spot.next);
			}
			return false;
		});
	}

	private spotAt(address: number): { routine: Routine; spot: Spot } | undefined {
		const routine = this.routines.find((r) => address >= r.from && address < r.to);
		// The address of a call that is waited for is in the middle of the instruction.
		for (let at = address; routine && at >= address - 3; at--) {
			const spot = routine.spots.get(at);
			if (spot) return { routine, spot };
		}
	}

	/** The start of the instruction that a byte address is in. */
	instruction(address: number): number {
		return this.spotAt(address)?.spot.address ?? address;
	}

	/**
	 * The RAM a pause in the middle of a line has caught half written: addresses the
	 * stores around `address` go to, when it is between two of them.
	 */
	storing(address: number): (number | 'pointer')[] {
		const spots = this.spotAt(address)?.routine.spots;
		// The start of a line is the end of the one before.
		if (!spots || this.allStops().some((stop) => stop.address === address)) return [];
		const all = [...spots.values()];
		const at = all.findIndex((spot) => spot.address === address);
		let [from, to] = [at, at];
		while (from > 0 && all[from - 1].stores !== undefined) from--;
		while (all[to]?.stores !== undefined) to++;
		return from < at && to > at ? all.slice(from, to).map((spot) => spot.stores!) : [];
	}

	// -- The stack -----------------------------------------------------------

	/**
	 * The functions running at a snapshot, innermost first. `stopped` is the stop the
	 * program is at, if it is at one: where a function is inlined at that same address,
	 * it has not been called yet.
	 */
	stack(snapshot: Snapshot, stopped: Copy | null = null): Frame[] {
		const frames: Frame[] = [];
		this.unwinder.stack(snapshot, this.interrupt).forEach((activation, k) => {
			const found = this.spotAt(activation.at);
			const path = found?.spot.path ?? [];
			const common = { activation, interrupt: this.interrupt(activation.at) };
			if (!path.length) {
				const name = readable(this.nameAt(activation.at));
				frames.push({ ...common, name, line: 0, copy: null, depth: -1 });
			}
			const top = k === 0 && stopped ? path.indexOf(stopped) : -1;
			for (let depth = top >= 0 ? top : path.length - 1; depth >= 0; depth--) {
				frames.push({ ...common, name: path[depth].name, line: found!.spot.lines[depth], copy: path[depth], depth });
			}
		});
		// What the Arduino core does around the sketch is nothing to look at.
		while (frames.length && !frames.at(-1)!.copy) frames.pop();
		return frames;
	}

	/** Whether an address is in an interrupt's function. */
	readonly interrupt = (address: number): boolean => /^__vector_\d+$/.test(this.nameAt(address));

	private nameAt(address: number): string {
		const root = this.spotAt(address)?.routine.root;
		return root ? (textOf(root.of, AT.name) ?? '') : '';
	}

	/** The copy to show at a stop at byte address `pc`, of those the stop was for. */
	shown(pc: number, copies: Iterable<Copy | null>): Copy | null {
		const path = this.spotAt(pc)?.spot.path ?? [];
		const depths = [...copies].map((copy) => (copy ? path.indexOf(copy) : -1)).filter((d) => d >= 0);
		return depths.length ? path[Math.min(...depths)] : null;
	}

	// -- Steps ---------------------------------------------------------------

	/**
	 * Where a step from the top of `frames` ends. A copy instead of a list: the step is
	 * into a function inlined where the program already is, and nothing has to run.
	 */
	step(kind: StepKind, snapshot: Snapshot, frames: Frame[]): Target[] | Copy {
		const top = frames.findIndex((f) => f.copy);
		if (top < 0) return this.roots(() => 0);
		const { copy, line, activation, depth } = frames[top];
		if (kind === 'into') {
			const spot = top === 0 ? this.spotAt(snapshot.pc * 2)?.spot : undefined;
			const inner = spot?.path[depth + 1];
			if (inner && this.allStops().some((s) => s.address === spot!.address && s.copy === inner)) return inner;
			return this.allStops()
				.filter((s) => !s.heading && !(s.copy === copy && s.line === line))
				.map((s) => ({ address: s.address, floor: 0, copy: s.copy }));
		}
		const found: Target[] = [];
		const activations = [...new Set(frames.slice(top).map((f) => f.activation))];
		if (kind === 'out') {
			const { routine, spot } = this.spotAt(activation.at)!;
			if (depth > 0) {
				// Out of an inlined copy: the first instruction that is not in it.
				for (const s of routine.spots.values()) {
					if (!s.path.includes(copy!)) continue;
					for (const next of this.after(routine, s)) {
						const out = routine.spots.get(next);
						if (!out || out.path.includes(copy!)) continue;
						// The call can be the last thing loop() does, with only the core after it.
						if (!out.path.includes(spot.path[depth - 1])) this.nextPass(found, activation, spot.path[0]);
						else found.push({ address: next, floor: this.floor(activation, next), copy: spot.path[depth - 1] });
					}
				}
			} else if (activations[1] && this.spotAt(activations[1].at)?.spot.path.length) {
				return [{ address: activations[1].pc, floor: activation.cfa, copy: null }];
			} else if (copy!.parent) {
				this.nextPass(found, activation, copy!);
			}
		} else this.along(found, activation, depth, (s) => !(s.copy === copy && s.line === line));

		// Once it has returned, any line of what called it, and so on up.
		let below = activation;
		for (const caller of activations.slice(1)) {
			this.along(found, caller, Infinity, () => true);
			below = caller;
		}
		// And from what the core calls in turn: from setup() to loop(), and round.
		if (!this.spotAt(below.at)?.spot.path.length || !this.spotAt(below.at)!.spot.path[0].parent) {
			found.push(...this.roots((s) => Math.max(0, below.cfa - (this.unwinder.depth(s.address) ?? 2) - 1)));
		}
		return found;
	}

	/** Out of loop(), or setup(), is into the next pass: its start, come to from outside. */
	private nextPass(found: Target[], activation: Activation, outer: Copy) {
		const spots = [...outer.routine.spots.values()];
		const entries = new Set(spots.filter((s) => !s.path.includes(outer)).flatMap((s) => s.next));
		for (const s of this.allStops()) {
			if (s.copy.routine !== outer.routine || s.copy !== outer.routine.spots.get(s.address)?.path[0]) continue;
			if (s.copy !== outer || entries.has(s.address)) {
				found.push({ address: s.address, floor: this.floor(activation, s.address), copy: s.copy });
			}
		}
	}

	/** The lines a function goes on to by itself, in the copies around `depth` and in the core's next. */
	private along(found: Target[], activation: Activation, depth: number, wanted: (stop: Stop) => boolean) {
		const at = this.spotAt(activation.at);
		if (!at) return;
		const path = at.spot.path.slice(0, depth + 1);
		for (const stop of this.allStops()) {
			if (stop.copy.routine !== at.routine || stop.heading || !wanted(stop)) continue;
			const outermost = at.routine.spots.get(stop.address)!.path[0];
			if (path.includes(stop.copy) || (stop.copy === outermost && !path.includes(outermost))) {
				found.push({ address: stop.address, floor: this.floor(activation, stop.address), copy: stop.copy });
			}
		}
	}

	private roots(floor: (stop: Stop) => number): Target[] {
		return this.allStops()
			.filter((s) => !s.heading && s.copy === s.copy.routine.spots.get(s.address)?.path[0])
			.map((s) => ({ address: s.address, floor: floor(s), copy: s.copy }));
	}

	private allStops(): Stop[] {
		return [...this.stops.values()].flat();
	}

	/**
	 * The lowest stack pointer `activation` has at an address of its own. A call of the
	 * same function from inside it is a whole frame further down, and what is pushed for
	 * a call and not yet taken back is less than one.
	 */
	private floor(activation: Activation, address: number): number {
		const depth = this.unwinder.depth(address);
		return depth === undefined ? 0 : Math.max(0, activation.cfa - 2 * depth + 1);
	}

	/**
	 * Every address the program can be stopped at and still be made sense of: not in the
	 * middle of storing a value of several bytes.
	 */
	anywhere(): Target[] {
		return this.routines.flatMap((routine) => {
			const spots = [...routine.spots.values()];
			return spots
				.filter((spot, k) => spot.stores === undefined || spots[k - 1]?.stores === undefined)
				.filter((spot) => this.unwinder.rules(spot.address))
				.map(({ address }) => ({ address, floor: 0, copy: null }));
		});
	}

	// -- Writes --------------------------------------------------------------

	/**
	 * The addresses at which a variable's memory is not what the text of the sketch says,
	 * because the compiler keeps its value in a register for a while and stores it later,
	 * or never, or stored it ahead of its line. `statements` are the ones that give it a
	 * value, and `is` tells a store to it. `aliased`: it can be stored to by other names.
	 */
	stale(statements: Assignment[], is: (stores: number | 'pointer') => boolean, aliased: boolean): Set<number> {
		const found = new Set<number>();
		const lineIn = (spot: Spot, copy: Copy) => spot.lines[spot.path.indexOf(copy)] ?? 0;
		const on = (spot: Spot, copy: Copy, { from, to }: Assignment) => {
			const line = lineIn(spot, copy);
			return line >= from && line <= to;
		};
		const stores = (spot: Spot) => spot.stores !== undefined && is(spot.stores);
		/** Where the lines of a stop are left with no store to the variable, and whether there is one in them. */
		const leave = ({ address, copy }: Stop, own: (line: number) => boolean) => {
			const seen = new Set<number>();
			const left: number[] = [];
			const queue = [address];
			let stored = false;
			while (queue.length) {
				const spot = copy.routine.spots.get(queue.pop()!);
				if (!spot || seen.has(spot.address)) continue;
				seen.add(spot.address);
				if (stores(spot)) stored = true;
				else for (const next of spot.next) {
					const after = copy.routine.spots.get(next);
					if (after && own(lineIn(after, copy))) queue.push(next);
					else left.push(next);
				}
			}
			return { left, stored };
		};
		/** Marks from `starts` on, up to where `ends` says so. */
		const spread = (routine: Routine, starts: number[], ends: (spot: Spot) => boolean, into: Set<number>) => {
			const queue = [...starts];
			while (queue.length) {
				const spot = routine.spots.get(queue.pop()!);
				if (!spot || into.has(spot.address)) continue;
				into.add(spot.address);
				if (!ends(spot)) queue.push(...spot.next);
			}
		};
		const heads: Stop[] = [];
		for (const statement of statements) {
			const stops = this.stopsWithin(statement.from, statement.to);
			if (!stops.length) {
				// No code of its own: done, if at all, somewhere else. The memory is behind from
				// the next line on, or where a block ends with it, once past the line before.
				const before = this.source.lineBefore(statement.from, (line) => this.stops.has(line));
				if (before && this.source.ends(statement.to)) {
					for (const stop of this.stopsOn(before)) {
						spread(stop.copy.routine, leave(stop, (line) => line === before).left, stores, found);
					}
					continue;
				}
				const next = this.breakable(statement.to + 1);
				for (const { address, copy } of this.stopsOn(next)) spread(copy.routine, [address], stores, found);
				continue;
			}
			heads.push(...stops);
			for (const stop of stops) {
				const { left, stored } = leave(stop, (line) => line >= statement.from && line <= statement.to);
				if (!stored || !statement.conditional) spread(stop.copy.routine, left, stores, found);
			}
		}
		if (aliased) return found;
		// A store away from every such line is a late one where the memory was behind, and
		// an early one anywhere else.
		const early = new Set<number>();
		for (const routine of this.routines) {
			for (const spot of routine.spots.values()) {
				if (!stores(spot) || found.has(spot.address)) continue;
				if (spot.path.some((copy) => statements.some((statement) => on(spot, copy, statement)))) continue;
				spread(routine, spot.next, (s) => s.next.some((next) => heads.some((h) => h.address === next)), early);
			}
		}
		return new Set([...found, ...early]);
	}

	private stopsWithin(from: number, to: number): Stop[] {
		return this.allStops().filter((s) => s.line >= from && s.line <= to);
	}
}

/** A copy and every one inlined into it. */
const within = (copy: Copy): Copy[] => [copy, ...copy.children.flatMap(within)];

const distance = (ranges: [number, number][], address: number) =>
	Math.min(...ranges.map(([from, to]) => (address < from ? from - address : address >= to ? address - to + 1 : 0)));

/** `__vector_1` as the sketch writes it. */
function readable(name: string): string {
	const vector = /^__vector_(\d+)$/.exec(name);
	return vector ? `ISR(${VECTORS[+vector[1] - 1] ?? vector[1]}_vect)` : name;
}

/** The line table of the whole program, by address. The last of several rows at one is the one that counts. */
function lineRows(debug: Debug): Row[] {
	const rows = debug.units.flatMap((unit) => unit.rows);
	return rows
		.map((row, k) => ({ row, k }))
		.sort((a, b) => a.row.address - b.row.address || Number(b.row.end) - Number(a.row.end) || a.k - b.k)
		.map(({ row }) => row);
}

function rowAt(rows: Row[], address: number): Row | undefined {
	let [low, high] = [0, rows.length];
	while (low < high) {
		const middle = (low + high) >> 1;
		if (rows[middle].address <= address) low = middle + 1;
		else high = middle;
	}
	const row = rows[low - 1];
	return row?.end ? undefined : row;
}
