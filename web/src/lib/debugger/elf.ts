// The parts of a compiled sketch the debugger reads: the ELF file's sections and
// its DWARF debug information. Written for one compiler, the GCC 7 of the Arduino
// toolchain, whose DWARF is version 2 to 4 with 32-bit offsets; anything else is
// refused rather than guessed at. See docs/design/debugger.md.

/** Reads little-endian numbers from bytes, moving on as it goes. */
export class Reader {
	private view: DataView;

	constructor(
		readonly bytes: Uint8Array,
		public at = 0,
		readonly end = bytes.length
	) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	get done() {
		return this.at >= this.end;
	}
	u8() {
		return this.view.getUint8(this.at++);
	}
	s8() {
		return this.view.getInt8(this.at++);
	}
	u16() {
		return this.view.getUint16((this.at += 2) - 2, true);
	}
	s16() {
		return this.view.getInt16((this.at += 2) - 2, true);
	}
	u32() {
		return this.view.getUint32((this.at += 4) - 4, true);
	}
	s32() {
		return this.view.getInt32((this.at += 4) - 4, true);
	}
	/** An 8-byte number, as near as a double gets to it: see `exact`. */
	u64() {
		return Number(this.view.getBigUint64((this.at += 8) - 8, true));
	}
	uleb() {
		let value = 0;
		for (let scale = 1; ; scale *= 128) {
			const byte = this.u8();
			value += (byte & 0x7f) * scale;
			if (byte < 128) return value;
		}
	}
	sleb() {
		let value = 0;
		for (let scale = 1; ; scale *= 128) {
			const byte = this.u8();
			value += (byte & 0x7f) * scale;
			if (byte < 128) return byte & 0x40 ? value - scale * 128 : value;
		}
	}
	take(length: number) {
		return this.bytes.subarray(this.at, (this.at += length));
	}
	text() {
		const start = this.at;
		while (this.u8() !== 0);
		return latin(this.bytes.subarray(start, this.at - 1));
	}
}

const latin = (bytes: Uint8Array) => String.fromCharCode(...bytes);

/** The sections of a 32-bit little-endian AVR ELF file, by name. */
export function sections(file: Uint8Array): Map<string, { address: number; bytes: Uint8Array }> {
	const head = new Reader(file);
	if (file.length < 52 || head.u32() !== 0x464c457f || head.u8() !== 1 || head.u8() !== 1) {
		throw new Error('Not a 32-bit little-endian ELF file.');
	}
	head.at = 18;
	if (head.u16() !== 83) throw new Error('Not a program for an AVR.');
	head.at = 32;
	const table = head.u32();
	head.at = 46;
	const [size, count, names] = [head.u16(), head.u16(), head.u16()];
	const headers = Array.from({ length: count }, (_, k) => {
		const r = new Reader(file, table + k * size);
		const [name, type] = [r.u32(), r.u32()];
		r.at += 4;
		const [address, offset, length] = [r.u32(), r.u32(), r.u32()];
		// A section with no contents in the file, as .bss, says so by its type.
		return { name, address, bytes: type === 8 ? new Uint8Array() : file.subarray(offset, offset + length) };
	});
	return new Map(headers.map(({ name, ...section }) => [new Reader(headers[names].bytes, name).text(), section]));
}

/** DWARF's numbers for the tags and attributes used here. */
export const TAG = {
	array: 0x01,
	class: 0x02,
	enumeration: 0x04,
	parameter: 0x05,
	block: 0x0b,
	member: 0x0d,
	pointer: 0x0f,
	reference: 0x10,
	unit: 0x11,
	structure: 0x13,
	typedef: 0x16,
	union: 0x17,
	inheritance: 0x1c,
	inlined: 0x1d,
	subrange: 0x21,
	base: 0x24,
	const: 0x26,
	enumerator: 0x28,
	subprogram: 0x2e,
	variable: 0x34,
	volatile: 0x35,
	rvalueReference: 0x42
} as const;

export const AT = {
	location: 0x02,
	name: 0x03,
	byteSize: 0x0b,
	stmtList: 0x10,
	lowPc: 0x11,
	highPc: 0x12,
	constValue: 0x1c,
	upperBound: 0x2f,
	abstractOrigin: 0x31,
	artificial: 0x34,
	count: 0x37,
	memberLocation: 0x38,
	declFile: 0x3a,
	declLine: 0x3b,
	encoding: 0x3e,
	external: 0x3f,
	frameBase: 0x40,
	specification: 0x47,
	type: 0x49,
	ranges: 0x55,
	callFile: 0x58,
	callLine: 0x59
} as const;

/**
 * An attribute's value. `offset` is a place in another section, and `ref` an entry
 * of .debug_info by its offset there.
 */
export type Value =
	| { kind: 'number'; value: number }
	| { kind: 'address'; value: number }
	| { kind: 'offset'; value: number }
	| { kind: 'ref'; value: number }
	| { kind: 'text'; value: string }
	| { kind: 'block'; value: Uint8Array };

/** One entry of .debug_info: a function, a variable, a type. */
export interface Die {
	offset: number;
	tag: number;
	attributes: Map<number, Value>;
	children: Die[];
	parent: Die | null;
	unit: Unit;
}

export interface Unit {
	/** What addresses in its location lists and ranges are relative to. */
	base: number;
	root: Die;
	files: string[];
	rows: Row[];
}

/** A row of the line table: from `address` on, the code is of `line` of `file`. */
export interface Row {
	address: number;
	file: string;
	line: number;
	/** The end of a stretch of code: `address` is the first past it, and has no line. */
	end: boolean;
}

export interface Debug {
	units: Unit[];
	dies: Map<number, Die>;
	section(name: string): Uint8Array;
}

/** The debug information of an ELF file. Throws when there is none. */
export function readDebug(file: Uint8Array): Debug {
	const all = sections(file);
	const section = (name: string) => all.get(name)?.bytes ?? new Uint8Array();
	const info = new Reader(section('.debug_info'));
	const dies = new Map<number, Die>();
	const units: Unit[] = [];
	if (info.done) throw new Error('The program has no debug information.');
	while (!info.done) {
		const start = info.at;
		const end = info.u32() + start + 4;
		const version = info.u16();
		if (version < 2 || version > 4) throw new Error(`Debug information of version ${version} is not supported.`);
		const abbreviations = readAbbreviations(section('.debug_abbrev'), info.u32());
		if (info.u8() !== 4) throw new Error('Debug information with addresses that are not 32-bit.');
		const unit = readUnit(info, start, end, version, abbreviations, section('.debug_str'), dies);
		info.at = end;
		if (!unit) continue;
		const lines = unit.root.attributes.get(AT.stmtList);
		if (lines && typeof lines.value === 'number') {
			Object.assign(unit, readLines(section('.debug_line'), lines.value));
		}
		units.push(unit);
	}
	return { units, dies, section };
}

interface Abbreviation {
	tag: number;
	children: boolean;
	attributes: [name: number, form: number][];
}

function readAbbreviations(bytes: Uint8Array, at: number): Map<number, Abbreviation> {
	const r = new Reader(bytes, at);
	const found = new Map<number, Abbreviation>();
	for (let code = r.uleb(); code !== 0; code = r.uleb()) {
		const entry: Abbreviation = { tag: r.uleb(), children: r.u8() === 1, attributes: [] };
		for (;;) {
			const [name, form] = [r.uleb(), r.uleb()];
			if (name === 0 && form === 0) break;
			entry.attributes.push([name, form]);
		}
		found.set(code, entry);
	}
	return found;
}

function readUnit(
	r: Reader,
	start: number,
	end: number,
	version: number,
	abbreviations: Map<number, Abbreviation>,
	strings: Uint8Array,
	dies: Map<number, Die>
): Unit | null {
	let unit: Unit | null = null;
	let parent = null as Die | null;
	while (r.at < end) {
		const offset = r.at;
		const code = r.uleb();
		if (code === 0) {
			parent = parent?.parent ?? null;
			if (!parent) break;
			continue;
		}
		const abbreviation = abbreviations.get(code);
		if (!abbreviation) throw new Error('The debug information is damaged.');
		const attributes = new Map<number, Value>();
		for (const [name, form] of abbreviation.attributes) {
			attributes.set(name, readForm(r, form, start, version, name, strings));
		}
		const die = { offset, tag: abbreviation.tag, attributes, children: [], parent } as unknown as Die;
		if (!unit) {
			const low = attributes.get(AT.lowPc);
			unit = { base: low?.kind === 'address' ? low.value : 0, root: die, files: [], rows: [] };
		}
		die.unit = unit;
		dies.set(offset, die);
		parent?.children.push(die);
		if (abbreviation.children) parent = die;
		else if (!parent) break;
	}
	return unit;
}

/** The attributes that point into another section where they are not a number. */
const LISTS = new Set<number>([AT.location, AT.frameBase, AT.ranges, AT.stmtList, AT.memberLocation]);

/** A number, or its 8 bytes when it is one that a double cannot hold. */
const exact = (value: number, bytes: () => Uint8Array, number: (value: number) => Value): Value =>
	Number.isSafeInteger(value) ? number(value) : { kind: 'block', value: bytes() };

/** The 8 bytes of the variable-length number at `at`. */
function leb(bytes: Uint8Array, at: number, signed: boolean): Uint8Array {
	let value = 0n;
	let shift = 0n;
	for (;;) {
		const byte = bytes[at++];
		value |= BigInt(byte & 0x7f) << shift;
		shift += 7n;
		if (byte < 128) {
			if (signed && byte & 0x40) value -= 1n << shift;
			break;
		}
	}
	const out = new DataView(new ArrayBuffer(8));
	out.setBigInt64(0, BigInt.asIntN(64, value), true);
	return new Uint8Array(out.buffer);
}

function readForm(r: Reader, form: number, unit: number, version: number, name: number, strings: Uint8Array): Value {
	const number = (value: number): Value => ({ kind: 'number', value });
	// Until version 4 an offset into a section had the form of a plain number.
	const wide = (value: number): Value =>
		version < 4 && LISTS.has(name) ? { kind: 'offset', value } : number(value);
	const ref = (value: number): Value => ({ kind: 'ref', value });
	const block = (length: number): Value => ({ kind: 'block', value: r.take(length) });
	const start = r.at;
	switch (form) {
		case 0x01:
			return { kind: 'address', value: r.u32() };
		case 0x03:
			return block(r.u16());
		case 0x04:
			return block(r.u32());
		case 0x05:
			return number(r.u16());
		case 0x06:
			return wide(r.u32());
		case 0x07:
			return exact(r.u64(), () => new Uint8Array(r.bytes.slice(r.at - 8, r.at)), wide);
		case 0x08:
			return { kind: 'text', value: r.text() };
		case 0x09:
		case 0x18:
			return block(r.uleb());
		case 0x0a:
			return block(r.u8());
		case 0x0b:
		case 0x0c:
			return number(r.u8());
		case 0x0d:
			return exact(r.sleb(), () => leb(r.bytes, start, true), number);
		case 0x0e:
			return { kind: 'text', value: new Reader(strings, r.u32()).text() };
		case 0x0f:
			return exact(r.uleb(), () => leb(r.bytes, start, false), number);
		case 0x10:
			return ref(r.u32());
		case 0x11:
			return ref(unit + r.u8());
		case 0x12:
			return ref(unit + r.u16());
		case 0x13:
			return ref(unit + r.u32());
		case 0x14:
			return ref(unit + r.u64());
		case 0x15:
			return ref(unit + r.uleb());
		case 0x16:
			return readForm(r, r.uleb(), unit, version, name, strings);
		case 0x17:
			return { kind: 'offset', value: r.u32() };
		case 0x19:
			return number(1);
		case 0x20:
			return number(r.u64());
		default:
			throw new Error(`Debug information in a form not known here: 0x${form.toString(16)}.`);
	}
}

/** The line table at `at` of .debug_line: the files it names, from 1, and its rows. */
function readLines(bytes: Uint8Array, at: number): { files: string[]; rows: Row[] } {
	const r = new Reader(bytes, at);
	const end = r.u32() + r.at;
	const version = r.u16();
	const program = r.u32() + r.at;
	const step = r.u8();
	if (version >= 4) r.u8();
	r.u8();
	const [lineBase, lineRange, opcodeBase] = [r.s8(), r.u8(), r.u8()];
	const operands = Array.from({ length: opcodeBase - 1 }, () => r.u8());
	while (r.bytes[r.at] !== 0) r.text();
	r.at++;
	const files = [''];
	const file = () => {
		const name = r.text();
		r.uleb();
		r.uleb();
		r.uleb();
		files.push(name.slice(name.lastIndexOf('/') + 1));
	};
	while (r.bytes[r.at] !== 0) file();

	const rows: Row[] = [];
	const fresh = () => ({ address: 0, file: 1, line: 1 });
	let state = fresh();
	const emit = (last = false) =>
		rows.push({ address: state.address, file: files[state.file] ?? '', line: state.line, end: last });
	r.at = program;
	while (r.at < end) {
		const opcode = r.u8();
		if (opcode >= opcodeBase) {
			const special = opcode - opcodeBase;
			state.address += Math.floor(special / lineRange) * step;
			state.line += lineBase + (special % lineRange);
			emit();
			continue;
		}
		switch (opcode) {
			case 0: {
				const next = r.uleb() + r.at;
				const kind = r.u8();
				if (kind === 1) {
					emit(true);
					state = fresh();
				} else if (kind === 2) state.address = r.u32();
				else if (kind === 3) file();
				r.at = next;
				break;
			}
			case 1:
				emit();
				break;
			case 2:
				state.address += r.uleb() * step;
				break;
			case 3:
				state.line += r.sleb();
				break;
			case 4:
				state.file = r.uleb();
				break;
			case 8:
				state.address += Math.floor((255 - opcodeBase) / lineRange) * step;
				break;
			case 9:
				state.address += r.u16();
				break;
			default:
				// Columns, statements and blocks: nothing here needs them.
				for (let k = 0; k < operands[opcode - 1]; k++) r.uleb();
		}
	}
	return { files, rows };
}

/** A number, an offset or a reference, whatever it is; nothing for a block or text. */
export function numberOf(die: Die, name: number): number | undefined {
	const value = die.attributes.get(name)?.value;
	return typeof value === 'number' ? value : undefined;
}

export function textOf(die: Die, name: number): string | undefined {
	const value = die.attributes.get(name)?.value;
	return typeof value === 'string' ? value : undefined;
}

/** The entry an attribute points at. */
export function follow(debug: Debug, die: Die, name: number): Die | undefined {
	const value = die.attributes.get(name);
	return value?.kind === 'ref' ? debug.dies.get(value.value) : undefined;
}

/** The entry something says it is a copy or the body of, as far back as it goes. */
export function origin(debug: Debug, die: Die): Die {
	const next = follow(debug, die, AT.abstractOrigin) ?? follow(debug, die, AT.specification);
	return next ? origin(debug, next) : die;
}

/** The addresses a function, a copy of one or a block covers, as [from, to) in bytes. */
export function rangesOf(debug: Debug, die: Die): [number, number][] {
	const low = die.attributes.get(AT.lowPc);
	const high = die.attributes.get(AT.highPc);
	if (low?.kind === 'address' && high && typeof high.value === 'number') {
		return [[low.value, high.kind === 'address' ? high.value : low.value + high.value]];
	}
	const at = numberOf(die, AT.ranges);
	if (at === undefined) return [];
	const found: [number, number][] = [];
	const r = new Reader(debug.section('.debug_ranges'), at);
	for (let base = die.unit.base; ; ) {
		const [from, to] = [r.u32(), r.u32()];
		if (from === 0 && to === 0) return found;
		if (from === 0xffffffff) base = to;
		else if (from < to) found.push([base + from, base + to]);
	}
}

/** Where something is kept: DWARF's expression for it, and from which address on that holds. */
export interface Location {
	expression: Uint8Array;
	/** -1 for one that holds everywhere. */
	from: number;
}

/**
 * What a location attribute says at `address`, or null where it says nothing.
 * `undefined` for no attribute at all.
 */
export function locationAt(debug: Debug, die: Die, name: number, address: number): Location | null | undefined {
	const value = die.attributes.get(name);
	if (value?.kind === 'block') return { expression: value.value, from: -1 };
	if (value?.kind !== 'offset') return undefined;
	const r = new Reader(debug.section('.debug_loc'), value.value);
	for (let base = die.unit.base; ; ) {
		const [from, to] = [r.u32(), r.u32()];
		if (from === 0 && to === 0) return null;
		if (from === 0xffffffff) {
			base = to;
			continue;
		}
		const expression = r.take(r.u16());
		if (address >= base + from && address < base + to) return { expression, from: base + from };
	}
}
