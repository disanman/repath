// Just enough of the AVR instruction set to follow a program without running it:
// how long each instruction is, where it can go next, and what it stores.

export interface Instruction {
	/** In bytes: 2 or 4. */
	size: number;
	/** Byte addresses it can go on to in the same function: after a call, the instruction after it. */
	next: number[];
	/** It jumps out to this address, as a call that does not come back here does. */
	leaves?: number;
	/** It jumps to an address worked out as the program runs: a `switch` by table. */
	anywhere?: boolean;
	call?: boolean;
	/** The RAM address it stores to, or 'pointer' where that is in a register. */
	stores?: number | 'pointer';
}

/** The instruction at byte address `at` of `flash`, part of a function in [from, to). */
export function decode(flash: Uint8Array, at: number, from: number, to: number): Instruction {
	const word = (a: number) => (flash[a] ?? 0xff) | ((flash[a + 1] ?? 0xff) << 8);
	const op = word(at);
	const size = long(op) ? 4 : 2;
	const after = at + size;
	const jump = (target: number): Instruction =>
		target >= from && target < to ? { size, next: [target] } : { size, next: [], leaves: target };

	if ((op & 0xfe0c) === 0x940c) {
		const target = (((op & 0x1f0) << 13) | ((op & 1) << 16) | word(at + 2)) * 2;
		return op & 2 ? { size, next: [after], call: true } : jump(target);
	}
	// rjmp, and rcall to the next instruction, which only makes room on the stack.
	if ((op & 0xf000) === 0xc000) return jump(after + signed(op & 0xfff, 12) * 2);
	if ((op & 0xf000) === 0xd000) return { size, next: [after], call: (op & 0xfff) !== 0 };
	if ((op & 0xf800) === 0xf000) return { size, next: [after, after + signed((op >> 3) & 0x7f, 7) * 2] };
	// cpse, sbrc and sbrs, sbic and sbis: the next instruction, or the one after it.
	if ((op & 0xfc00) === 0x1000 || (op & 0xfc08) === 0xfc00 || (op & 0xfd00) === 0x9900) {
		return { size, next: [after, after + (long(word(after)) ? 4 : 2)] };
	}
	if (op === 0x9508 || op === 0x9518) return { size, next: [] };
	if (op === 0x9409) return { size, next: [], anywhere: true };
	if (op === 0x9509) return { size, next: [after], call: true };
	if ((op & 0xfe0f) === 0x9200) return { size, next: [after], stores: word(at + 2) };
	const pointer =
		(op & 0xd200) === 0x8200 || [0x1, 0x2, 0x9, 0xa, 0xc, 0xd, 0xe].some((low) => (op & 0xfe0f) === (0x9200 | low));
	return pointer ? { size, next: [after], stores: 'pointer' } : { size, next: [after] };
}

/** An instruction less its registers, constants and targets: what two copies of the same code share. */
export function shape(op: number): number {
	if (op < 0x3000) return op & (op < 0x400 ? 0xff00 : 0xfc00);
	if (op < 0x8000 || op >> 12 === 0xc || op >> 12 === 0xd || op >> 12 === 0xe) return op & 0xf000;
	if ((op & 0xd000) === 0x8000) return op & 0xd208;
	if (op < 0xa000) return op & (op >= 0x9c00 ? 0xfc00 : op >= 0x9600 ? 0xff00 : 0xfe0f);
	return op & (op < 0xc000 ? 0xf800 : op < 0xf800 ? 0xfc07 : 0xfe00);
}

/** jmp, call, lds and sts take two words; everything else takes one. */
const long = (op: number) => (op & 0xfe0c) === 0x940c || (op & 0xfc0f) === 0x9000;

const signed = (value: number, bits: number) => (value >= 1 << (bits - 1) ? value - (1 << bits) : value);
