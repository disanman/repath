// The values of a stopped sketch's variables, from the chip's registers and memory
// and what the compiler wrote down about where each is kept. The rule is that no
// value is better than a wrong one: see docs/design/debugger.md.

import { AT, TAG, type Die, type Location, Reader, follow, locationAt, numberOf, origin, textOf } from './elf';
import type { Frame, Program } from './program';
import type { Assignment } from './source';
import type { Activation, Snapshot } from './unwind';

/**
 * Why a variable has a value to show or none. `gone`: the compiler has removed it.
 * `away`: it is not kept at this place in the program. `unset`: its line has not run
 * yet. `behind`: its value is in use somewhere else and the memory is out of date.
 * `unknown`: it is kept in a way not known here.
 */
export type State = 'value' | 'gone' | 'away' | 'unset' | 'behind' | 'unknown';

export interface Variable {
	name: string;
	type: string;
	state: State;
	/** As the sketch would write it; empty with no value. */
	text: string;
	/** The members of a structure and the elements of an array. */
	parts: Variable[];
}

/** Where RAM starts in the compiler's addresses, and where EEPROM does. */
const RAM = 0x800000;
const EEPROM = 0x810000;
/**
 * Where the flash is put here, past all of those. The compiler has it at 0, but so are
 * the registers and the RAM in an address worked out from what the chip holds.
 */
const FLASH = 0x1000000;
/** References inside what a reference refers to, to follow: they can go round in a circle. */
const DEEPEST = 4;
/** Elements of an array to show; one of the chip's whole memory helps nobody. */
const MOST = 64;

/** A value's bytes, and the RAM address they are at, for one that is in RAM. */
interface Place {
	bytes: (number | undefined)[];
	address?: number;
	/** It is a constant in the flash, where a pointer is most often to something else in it. */
	flash?: boolean;
}

/** What a value in memory is called in the sketch, to look for what gives it a value. */
interface Origin {
	name: string;
	part: string;
	/** The lines on which its name means it. */
	from: number;
	to: number;
	line: number;
	/** It is in its function's frame, and not at an address of its own. */
	framed?: boolean;
}

export class Values {
	private stale = new Map<string, Set<number>>();
	/** How many references deep the reading is. */
	private depth = 0;
	private globalDies: Die[];

	constructor(private readonly program: Program) {
		this.globalDies = [...program.debug.dies.values()].filter((die) => {
			if (die.tag !== TAG.variable || !program.inSketch(origin(program.debug, die), AT.declFile)) return false;
			for (let outer = die.parent; outer; outer = outer.parent) {
				if ([TAG.subprogram, TAG.structure, TAG.class].some((tag) => outer.tag === tag)) return false;
			}
			return true;
		});
	}

	/** The sketch's global variables, in the order of its text. */
	globals(snapshot: Snapshot, frames: Frame[]): Variable[] {
		const found = new Map<string, { line: number; variable: Variable }>();
		const last = this.program.source.lines.length;
		for (const die of this.globalDies) {
			const of = origin(this.program.debug, die);
			const name = textOf(of, AT.name);
			const line = numberOf(of, AT.declLine) ?? 0;
			if (!name || (found.has(name) && found.get(name)!.variable.state !== 'gone')) continue;
			const about = { name, part: '', from: line, to: last, line };
			found.set(name, { line, variable: this.variable(die, name, snapshot, frames, frames[0]?.activation, about) });
		}
		// The compiler leaves one it removed out of the debug information too.
		for (const { name, line } of this.program.source.globals()) {
			if (!found.has(name)) found.set(name, { line, variable: { name, type: '', state: 'gone', text: '', parts: [] } });
		}
		return [...found.values()].sort((a, b) => a.line - b.line).map(({ variable }) => variable);
	}

	/** The parameters and local variables that can be seen from a frame's line, innermost first. */
	locals(snapshot: Snapshot, frames: Frame[], frame: Frame): Variable[] {
		const { copy, line, activation } = frame;
		if (!copy) return [];
		const { debug, source } = this.program;
		// The copy lists only what is left in it; the function itself has them all.
		const kept = new Map<Die, Die[]>();
		for (const die of inside(copy.die)) {
			const of = origin(debug, die);
			kept.set(of, [...(kept.get(of) ?? []), die]);
		}
		const found = new Map<string, { line: number; variable: Variable }>();
		for (const of of inside(copy.of)) {
			const name = textOf(of, AT.name);
			const declared = numberOf(of, AT.declLine) ?? 0;
			if (!name || origin(debug, of) !== of || numberOf(of, AT.artificial)) continue;
			const parameter = of.tag === TAG.parameter;
			const [from, to] = parameter ? source.functionLines(declared) : source.scope(name, declared);
			if (!parameter && (line < from || line > to)) continue;
			// One declared in an inner block hides one of the same name outside.
			if ((found.get(name)?.line ?? -1) > declared) continue;
			const about = { name, part: '', from, to, line: declared };
			const all = (kept.get(of) ?? [of]).map((die) => this.variable(die, name, snapshot, frames, activation, about));
			const variable = all.find((v) => v.state === 'value') ?? all[0];
			const fixed = (kept.get(of) ?? [of]).some((die) => isStatic(die));
			if (line === declared && !parameter && !fixed) {
				// Its own line has not finished. Only a loop's comes round again, and then
				// only a register is known to hold it by now.
				const again = source.loops(line) && variable.state === 'value' && !this.inMemory(kept.get(of) ?? [], activation);
				const state = source.loops(line) && variable.state !== 'gone' ? 'away' : 'unset';
				if (!again) Object.assign(variable, { state, text: '', parts: [] });
			}
			found.set(name, { line: declared, variable });
		}
		return [...found.values()].sort((a, b) => a.line - b.line).map(({ variable }) => variable);
	}

	private inMemory(dies: Die[], activation: Activation): boolean {
		return dies.some((die) => {
			const op = locationAt(this.program.debug, die, AT.location, activation.at)?.expression[0] ?? 0;
			return op === 0x03 || op === 0x91 || (op >= 0x70 && op <= 0x8f);
		});
	}

	private variable(
		die: Die,
		name: string,
		snapshot: Snapshot,
		frames: Frame[],
		activation: Activation | undefined,
		about: Origin
	): Variable {
		const { debug } = this.program;
		const type = follow(debug, die, AT.type) ?? follow(debug, origin(debug, die), AT.type);
		const none = (state: State): Variable => ({ name, type: typeName(this.program, type), state, text: '', parts: [] });
		const size = sizeOf(this.program, type);
		const constant = die.attributes.get(AT.constValue);
		let place: Place | State;
		if (constant?.kind === 'number') place = { bytes: toBytes(constant.value, size) };
		else if (constant?.kind === 'block') place = { bytes: [...constant.value] };
		else {
			const at = activation?.at ?? -1;
			const location = locationAt(debug, die, AT.location, at);
			if (location === undefined || location?.expression.length === 0) return none('gone');
			if (location === null || this.isAhead(location, at, about)) return none('away');
			place = this.place(location.expression, size, snapshot, activation, die);
		}
		if (typeof place === 'string') return none(place);
		return this.read(name, type, place, snapshot, frames, { ...about, framed: !isStatic(die) });
	}

	/**
	 * Whether a value could be the one a line is still to give. Where the compiler has
	 * worked a statement out beforehand there are no instructions for it, and it says
	 * the result is there from the start of the line on. What is in a register or in
	 * memory has been put there by an instruction that has run.
	 */
	private isAhead({ expression, from }: Location, at: number, about: Origin): boolean {
		if (from !== at || !expression.includes(0x9f)) return false;
		return this.assignments(about).length > 0;
	}

	/** Works out a location: the bytes it stands for, or why there are none. */
	private place(
		expression: Uint8Array,
		size: number,
		snapshot: Snapshot,
		activation: Activation | undefined,
		die: Die
	): Place | State {
		const register = (n: number) => (n < 32 ? activation?.registers[n] : undefined);
		// A sum with registers in it takes two at a time, whatever the size of what is in
		// them. All of a long is not there, and neither is a byte alone, which matters
		// once its high bits are moved down.
		let pairs = false;
		let down = false;
		const pair = (n: number) => {
			if (n === 32) return activation?.sp;
			const [low, high] = [register(n), register(n + 1)];
			return low === undefined || high === undefined ? undefined : (high << 8) | low;
		};
		const frameBase = (): number | undefined => {
			let outer: Die | null = die;
			while (outer && outer.tag !== TAG.subprogram) outer = outer.parent;
			const base = outer && locationAt(this.program.debug, outer, AT.frameBase, activation?.at ?? -1)?.expression;
			if (!base?.length) return undefined;
			const r = new Reader(base);
			const op = r.u8();
			if (op === 0x9c) return activation?.cfa;
			// A register pair, in one go or a byte at a time, or one with an offset.
			if (op >= 0x50 && op <= 0x6f) return pair(op - 0x50);
			if (op === 0x90) return pair(r.uleb());
			if (op >= 0x70 && op <= 0x8f) return add(pair(op - 0x70), r.sleb());
			if (op === 0x92) return add(pair(r.uleb()), r.sleb());
			return undefined;
		};
		const bytes: Place['bytes'] = [];
		let address: number | undefined;
		let pieces = false;
		const stack: (number | undefined)[] = [];
		let held: { register: number } | 'value' | null = null;
		let empty = true;
		let flash = false;
		const unsure = (length: number) => pairs && (length > 2 || (length < 2 && down));
		const flush = (length: number) => {
			for (let k = 0; k < length; k++) {
				if (empty) bytes.push(undefined);
				else if (held === 'value') bytes.push(unsure(length) ? undefined : toBytes(stack.at(-1), length)[k]);
				else if (held) bytes.push(register(held.register + k));
				else {
					const at = add(stack.at(-1), k);
					if (k === 0 && !pieces) address = at;
					bytes.push(at === undefined ? undefined : this.byte(snapshot, at));
				}
			}
			stack.length = 0;
			held = null;
			empty = true;
		};
		const r = new Reader(expression);
		const push = (value: number | undefined) => stack.push(value);
		const two = (f: (a: number, b: number) => number | undefined) => {
			const [b, a] = [stack.pop(), stack.pop()];
			push(a === undefined || b === undefined ? undefined : f(a, b));
		};
		while (!r.done) {
			const op = r.u8();
			if (op !== 0x93) empty = false;
			if (op === 0x1b || op === 0x25 || op === 0x26) down = true;
			if (op === 0x03) {
				const at = r.u32();
				if (at < RAM) flash = true;
				push(at < RAM ? FLASH + at : at);
			}
			else if (op === 0x08) push(r.u8());
			else if (op === 0x09) push(r.s8());
			else if (op === 0x0a) push(r.u16());
			else if (op === 0x0b) push(r.s16());
			else if (op === 0x0c) push(r.u32());
			else if (op === 0x0d) push(r.s32());
			else if (op === 0x10) push(r.uleb());
			else if (op === 0x11) push(r.sleb());
			else if (op === 0x12) push(stack.at(-1));
			else if (op === 0x1a) two((a, b) => a & b);
			// Both are of 16 bits, and from half the range on nothing says if they are negative.
			else if (op === 0x1b) two((a, b) => (Math.max(a, b) < 0x8000 && b ? Math.trunc(a / b) : undefined));
			else if (op === 0x1c) two((a, b) => a - b);
			else if (op === 0x1e) two((a, b) => a * b);
			else if (op === 0x1f) push(minus(stack.pop()));
			else if (op === 0x20) push(invert(stack.pop()));
			else if (op === 0x21) two((a, b) => a | b);
			else if (op === 0x22) two((a, b) => a + b);
			else if (op === 0x23) push(add(stack.pop(), r.uleb()));
			else if (op === 0x24) two((a, b) => a << b);
			else if (op === 0x25) two((a, b) => a >>> b);
			else if (op === 0x26) two((a, b) => a >> b);
			else if (op === 0x27) two((a, b) => a ^ b);
			else if (op >= 0x30 && op <= 0x4f) push(op - 0x30);
			else if (op >= 0x50 && op <= 0x6f) held = { register: op - 0x50 };
			else if (op === 0x90) held = { register: r.uleb() };
			else if ((op >= 0x70 && op <= 0x8f) || op === 0x92) {
				const from = op === 0x92 ? r.uleb() : op - 0x70;
				if (from < 32) pairs = true;
				push(add(pair(from), r.sleb()));
			}
			else if (op === 0x91) push(add(frameBase(), r.sleb()));
			else if (op === 0x94) {
				const [at, length] = [stack.pop(), r.u8()];
				const read = Array.from({ length }, (_, k) => (at === undefined ? undefined : this.byte(snapshot, at + k)));
				push(read.reduceRight<number | undefined>((v, b) => (v === undefined || b === undefined ? undefined : v * 256 + b), 0));
			} else if (op === 0x9f) held = 'value';
			else if (op === 0x93) {
				flush(r.uleb());
				pieces = true;
			} else {
				// What a register held when the function was called, what a pointer that is gone
				// pointed at, or a sum not known here: nothing in the chip holds the value.
				return 'away';
			}
		}
		if (!pieces) flush(size);
		return { bytes, address: pieces ? undefined : ramAddress(address), flash };
	}

	private byte(snapshot: Snapshot, address: number): number | undefined {
		if (address >= FLASH) return this.program.flash[address - FLASH];
		if (address >= EEPROM) return undefined;
		if (address >= RAM) return snapshot.data[address - RAM];
		// Worked out from a register, or from a pointer in memory.
		return address < 0x100 ? undefined : snapshot.data[address];
	}

	/** Puts a value of some type into words, and takes it apart. */
	private read(
		name: string,
		type: Die | undefined,
		place: Place,
		snapshot: Snapshot,
		frames: Frame[],
		about: Origin | null
	): Variable {
		const { program } = this;
		const variable: Variable = { name, type: typeName(program, type), state: 'value', text: '', parts: [] };
		const real = plain(program, type);
		const without = (state: State) => Object.assign(variable, { state, text: '', parts: [] });
		if (!real) return without('unknown');
		const size = sizeOf(program, real);
		const slice = (from: number, length: number): Place => ({
			bytes: place.bytes.slice(from, from + length),
			address: place.address === undefined ? undefined : place.address + from,
			flash: place.flash
		});

		if (real.tag === TAG.structure || real.tag === TAG.class || real.tag === TAG.union) {
			const own = real.children.some((c) => c.tag === TAG.subprogram && textOf(c, AT.name)?.startsWith('operator'));
			for (const { die, offset, length } of members(program, real)) {
				const member = textOf(die, AT.name) ?? '';
				// An object with operators of its own is given values by calling them.
				const inner = about && !own ? { ...about, part: `${about.part}.${member}` } : null;
				if (die.attributes.has(0x0d)) {
					const memberType = typeName(program, follow(program.debug, die, AT.type));
					variable.parts.push({ name: member, type: memberType, state: 'unknown', text: '', parts: [] });
				} else {
					const at = slice(offset, length);
					variable.parts.push(this.read(member, follow(program.debug, die, AT.type), at, snapshot, frames, inner));
				}
			}
			if (textOf(real, AT.name) === 'String') return this.string(variable, real, place, snapshot);
			variable.text = summary(variable.parts, (v) => `${v.name}: ${v.text || '?'}`);
			return variable;
		}
		if (about && place.address !== undefined && this.isBehind(about, place.address, size, real, frames)) return without('behind');

		if (real.tag === TAG.array) {
			const element = follow(program.debug, real, AT.type);
			const [count = 0, ...rest] = lengths(real);
			const each = sizeOf(program, element) * rest.reduce((a, b) => a * b, 1);
			if (!rest.length && isText(program, element)) {
				if (place.bytes.slice(0, count).includes(undefined)) return without('away');
				const text = place.bytes.slice(0, count) as number[];
				const end = text.indexOf(0);
				variable.text = quoted(end < 0 ? text : text.slice(0, end));
				return variable;
			}
			// A row of a table is an array itself, of the lengths left.
			const row = rest.length ? ({ ...real, children: real.children.slice(1) } as Die) : element;
			for (let k = 0; k < Math.min(count, MOST); k++) {
				variable.parts.push(this.read(`[${k}]`, row, slice(k * each, each), snapshot, frames, null));
			}
			variable.text = summary(variable.parts, (v) => v.text || '?', count);
			return variable;
		}

		const bytes = place.bytes.slice(0, size);
		if (!bytes.length || bytes.includes(undefined)) return without('away');
		const known = bytes as number[];
		if (real.tag === TAG.reference || real.tag === TAG.rvalueReference) {
			const at = known[0] | (known[1] << 8);
			const target = follow(program.debug, real, AT.type);
			const length = sizeOf(program, target);
			if (at < 0x100 || place.flash || this.depth >= DEEPEST) return without('unknown');
			const there = { bytes: Array.from({ length }, (_, k) => snapshot.data[at + k]), address: at };
			// Not checked for being behind: what it refers to has another name.
			this.depth++;
			const referred = this.read(name, target, there, snapshot, frames, null);
			this.depth--;
			return { ...referred, type: variable.type };
		}
		const text = scalar(program, real, known, place.flash ? null : snapshot);
		if (text === undefined) return without('unknown');
		variable.text = text;
		return variable;
	}

	/** An Arduino String, as its text. */
	private string(variable: Variable, type: Die, place: Place, snapshot: Snapshot): Variable {
		const number = (name: string) => {
			const member = members(this.program, type).find(({ die }) => textOf(die, AT.name) === name);
			if (!member) return undefined;
			const [low, high] = [place.bytes[member.offset], place.bytes[member.offset + 1]];
			return low === undefined || high === undefined ? undefined : low | (high << 8);
		};
		const [buffer, length] = [number('buffer'), number('len')];
		if (buffer === undefined || length === undefined) return { ...variable, state: 'away', text: '', parts: [] };
		const text = buffer ? Array.from({ length: Math.min(length, 0x900) }, (_, k) => snapshot.data[buffer + k] ?? 0) : [];
		return { ...variable, text: quoted(text), parts: [] };
	}

	/** Whether the memory of a variable is not what the sketch has given it. */
	private isBehind(about: Origin, address: number, size: number, type: Die, frames: Frame[]): boolean {
		const { program } = this;
		// In a function's frame there are no two calls alike: any store by a register counts.
		const key = `${about.framed ? 'frame' : address}:${size}:${about.name}${about.part}:${about.line}`;
		let stale = this.stale.get(key);
		if (!stale) {
			const loose = about.framed || type.tag === TAG.array || program.source.pointedAt(about.name);
			const is = (stores: number | 'pointer') =>
				stores === 'pointer' ? loose : stores >= address && stores < address + size;
			const aliased = loose || program.source.passed(about.name);
			this.stale.set(key, (stale = program.stale(this.assignments(about), is, aliased)));
		}
		return frames.some(({ activation }) => {
			const at = program.instruction(activation.at);
			const half = program.storing(at).some((to) => (to === 'pointer' ? size > 1 : to >= address && to < address + size));
			return stale.has(at) || half;
		});
	}

	/** The statements that give a value to a variable, or to the part of it asked about. */
	private assignments(about: Origin): Assignment[] {
		return this.program.source
			.assignments(about.name)
			.filter(({ part }) => part.startsWith(about.part) || about.part.startsWith(part))
			.filter(({ from }) => from >= about.from && from <= about.to && !this.hidden(about, from));
	}

	/** Whether `name` means a local variable on `line`, and not the one asked about. */
	private hidden(about: Origin, line: number): boolean {
		const { program } = this;
		const holder = program.functionAt(line);
		return !!holder && inside(holder.die).some((die) => {
			const declared = numberOf(die, AT.declLine) ?? 0;
			if (textOf(die, AT.name) !== about.name || declared === about.line) return false;
			const [from, to] = die.tag === TAG.parameter ? [holder.from, holder.to] : program.source.scope(about.name, declared);
			return line >= from && line <= to;
		});
	}
}

/** The parameters and variables of a function or a copy of one, and of the blocks in it. */
function inside(die: Die): Die[] {
	return die.children.flatMap((child) =>
		child.tag === TAG.block ? inside(child) : child.tag === TAG.parameter || child.tag === TAG.variable ? [child] : []
	);
}

/** Whether a variable has one place in memory for the whole run. */
const isStatic = (die: Die) => {
	const location = die.attributes.get(AT.location);
	return location?.kind === 'block' && location.value[0] === 0x03 && location.value.length === 5;
};

const add = (a: number | undefined, b: number) => (a === undefined ? undefined : a + b);
const minus = (a: number | undefined) => (a === undefined ? undefined : -a);
const invert = (a: number | undefined) => (a === undefined ? undefined : ~a);

const ramAddress = (address: number | undefined) =>
	address === undefined || address >= EEPROM ? undefined : address >= RAM ? address - RAM : address;

/** A whole number as the bytes that hold it. One past what a double holds is not known to the last. */
function toBytes(value: number | undefined, size: number): (number | undefined)[] {
	return Array.from({ length: size }, (_, k) =>
		value === undefined || !Number.isSafeInteger(value) ? undefined : ((Math.floor(value / 256 ** k) % 256) + 256) % 256
	);
}

/** The type itself, past the names given to it and what may be done with it. */
function plain(program: Program, type: Die | undefined): Die | undefined {
	let real = type;
	while (real && [TAG.typedef, TAG.const, TAG.volatile].some((tag) => real!.tag === tag)) {
		real = follow(program.debug, real, AT.type);
	}
	return real;
}

function typeName(program: Program, type: Die | undefined): string {
	if (!type) return 'void';
	const inner = () => typeName(program, follow(program.debug, type, AT.type));
	const name = textOf(type, AT.name);
	if (type.tag === TAG.const) return inner().endsWith('*') ? `${inner()} const` : `const ${inner()}`;
	// Every read of it is a read of the memory, which is what is shown anyway.
	if (type.tag === TAG.volatile) return inner();
	if (type.tag === TAG.pointer) return `${inner()}*`;
	if (type.tag === TAG.reference || type.tag === TAG.rvalueReference) return `${inner()}&`;
	if (type.tag === TAG.array) return `${inner()}${lengths(type).map((n) => `[${n}]`).join('')}`;
	return SHORT[name ?? ''] ?? name ?? 'struct';
}

/** Types by the names the Arduino reference gives them. */
const SHORT: Record<string, string> = {
	'unsigned char': 'byte',
	'long int': 'long',
	'short int': 'short',
	'long unsigned int': 'unsigned long',
	'short unsigned int': 'unsigned short',
	'long long int': 'long long',
	'long long unsigned int': 'unsigned long long'
};

function lengths(array: Die): number[] {
	return array.children
		.filter((c) => c.tag === TAG.subrange)
		.map((c) => numberOf(c, AT.count) ?? (numberOf(c, AT.upperBound) ?? -1) + 1);
}

function sizeOf(program: Program, type: Die | undefined): number {
	const real = plain(program, type);
	if (!real) return 0;
	if (real.tag === TAG.array) {
		return lengths(real).reduce((a, b) => a * b, sizeOf(program, follow(program.debug, real, AT.type)));
	}
	return numberOf(real, AT.byteSize) ?? (real.tag === TAG.pointer || real.tag === TAG.reference ? 2 : 0);
}

/** The members of a structure, those it inherits first. */
function members(program: Program, type: Die): { die: Die; offset: number; length: number }[] {
	return type.children.flatMap((die) => {
		const inherited = die.tag === TAG.inheritance;
		if (die.tag !== TAG.member && !inherited) return [];
		if (textOf(die, AT.name)?.startsWith('_vptr') || numberOf(die, AT.external)) return [];
		const at = die.attributes.get(AT.memberLocation);
		// `DW_OP_plus_uconst n`, or just n.
		const offset = at?.kind === 'block' ? new Reader(at.value, 1).uleb() : typeof at?.value === 'number' ? at.value : 0;
		const inner = follow(program.debug, die, AT.type);
		if (inherited) {
			const base = plain(program, inner);
			return base ? members(program, base).map((m) => ({ ...m, offset: m.offset + offset })) : [];
		}
		return [{ die, offset, length: sizeOf(program, inner) }];
	});
}

/** Whether a type is `char`, whose arrays are text. */
const isText = (program: Program, type: Die | undefined) => {
	const real = plain(program, type);
	return !!real && real.tag === TAG.base && textOf(real, AT.name) === 'char';
};

/** A number, a character, a truth value or an address. */
/** The number an enumerator stands for, whatever its size. */
function wholeOf(die: Die): bigint | undefined {
	const constant = die.attributes.get(AT.constValue);
	if (constant?.kind === 'number') return BigInt(constant.value);
	if (constant?.kind !== 'block') return undefined;
	const whole = [...constant.value].reduceRight((value, byte) => value * 256n + BigInt(byte), 0n);
	// One below zero is one of several signed numbers.
	const signed = die.parent?.children.some((other) => (numberOf(other, AT.constValue) ?? 0) < 0);
	return signed ? BigInt.asIntN(64, whole) : whole;
}

/** Puts a number into words; a pointer to text with the text, given the memory it is in. */
function scalar(program: Program, type: Die, bytes: number[], snapshot: Snapshot | null): string | undefined {
	const view = new DataView(new Uint8Array(bytes).buffer);
	const unsigned = () => bytes.reduceRight((value, byte) => value * 256 + byte, 0);
	const signed = () => (bytes.at(-1)! & 0x80 ? unsigned() - 256 ** bytes.length : unsigned());
	if (type.tag === TAG.enumeration) {
		const whole = bytes.reduceRight((value, byte) => value * 256n + BigInt(byte), 0n);
		const named = type.children.find((c) => {
			const value = wholeOf(c);
			return value !== undefined && BigInt.asUintN(bytes.length * 8, value) === whole;
		});
		return named ? `${textOf(named, AT.name)} (${wholeOf(named)})` : String(whole);
	}
	if (type.tag === TAG.pointer) {
		const at = unsigned();
		const target = follow(program.debug, type, AT.type);
		const hex = `0x${at.toString(16).padStart(4, '0')}`;
		if (at === 0) return 'nullptr';
		if (!snapshot || !isText(program, target) || at < 0x100 || at >= 0x900) return hex;
		const text: number[] = [];
		for (let k = at; k < 0x900 && snapshot.data[k]; k++) text.push(snapshot.data[k]);
		return `${hex} ${quoted(text)}`;
	}
	if (type.tag !== TAG.base) return undefined;
	switch (numberOf(type, AT.encoding)) {
		case 2:
			return unsigned() ? 'true' : 'false';
		case 4:
			return bytes.length === 4 ? decimal(view.getFloat32(0, true)) : undefined;
		case 5:
		case 6: {
			if (bytes.length === 8) return String(view.getBigInt64(0, true));
			const value = signed();
			return textOf(type, AT.name) === 'char' && value >= 32 && value < 127
				? `'${String.fromCharCode(value)}' (${value})`
				: String(value);
		}
		case 7:
		case 8:
			return bytes.length === 8 ? String(view.getBigUint64(0, true)) : String(unsigned());
	}
	return undefined;
}

/** The shortest number that is this one among those of 32 bits: 0.1, not 0.10000000149. */
function decimal(value: number): string {
	for (let digits = 1; digits < 9; digits++) {
		const short = Number(value.toPrecision(digits));
		if (Math.fround(short) === value) return String(short);
	}
	return String(Number(value.toPrecision(9)));
}

function quoted(bytes: number[]): string {
	const known: Record<number, string> = { 9: '\\t', 10: '\\n', 13: '\\r', 34: '\\"', 92: '\\\\' };
	const text = bytes.map((b) =>
		known[b] ?? (b >= 32 && b < 127 ? String.fromCharCode(b) : `\\x${b.toString(16).padStart(2, '0')}`)
	);
	return `"${text.slice(0, 200).join('')}${text.length > 200 ? '…' : ''}"`;
}

/** The first few parts of something in one line. */
function summary(parts: Variable[], one: (part: Variable) => string, count = parts.length): string {
	const shown = parts.slice(0, 8).map(one).join(', ');
	return `{${shown}${count > 8 ? ', …' : ''}}`;
}
