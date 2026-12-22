/**
 * What the palette draws for a chip: the package lying on its side, with a
 * mark on it for the job it does.
 *
 * The drawing's own symbol is no use at this size. Its pin names and part
 * number are what tell one package from another, and in a 46x34 icon they are
 * under three pixels tall, so eighty chips came out as the same empty box. On
 * its side the body is wide enough for a mark that can be read.
 *
 * A gate carries the gate, in the standard the drawing is read in. The rest
 * carry a word or a shape a data sheet would use.
 */

import type { ChipDef } from './chips';
import type { Shape, SymbolLabel } from './symbols';

type GateKind = 'and' | 'nand' | 'or' | 'nor' | 'xor' | 'xnor' | 'not' | 'buffer';

/** A gate, a word, or a shape of its own from `SHAPES`. */
export type ChipMark = { gate: GateKind; schmitt?: boolean } | { text: string } | { shape: keyof typeof SHAPES };

export interface IconDrawing {
	shapes: Shape[];
	labels: SymbolLabel[];
}

const path = (d: string, fill = false): Shape => ({ kind: 'path', d, fill });
const bubble = (cx: number): Shape => ({ kind: 'circle', cx, cy: 0, r: 3 });

/** Marks about their own centre, inside 48 by 32: what the body has room for. */
const SHAPES = {
	/** A buffer with its enable coming down onto it. */
	tristate: [path('M-14 -13 L10 0 L-14 13 Z'), path('M-2 -13 V-7')],
	/** Both ways across the bus. */
	transceiver: [path('M-18 -6 H18 M12 -11 L18 -6 L12 -1'), path('M18 7 H-18 M-12 2 L-18 7 L-12 12')],
	timer: [path('M-20 9 H-12 V-9 H0 V9 H8 V-9 H20')],
	opamp: [path('M-15 -15 L15 0 L-15 15 Z'), path('M-11 -6 H-5 M-8 -9 V-3 M-11 6 H-5')],
	/** The op-amp's triangle, with an output that is one level or the other. */
	comparator: [path('M-15 -15 L15 0 L-15 15 Z'), path('M-11 4 H-6 V-4 H-1')],
	switch: [
		path('M-22 6 H-13 M13 6 H22'),
		{ kind: 'circle', cx: -11, cy: 6, r: 2 },
		{ kind: 'circle', cx: 11, cy: 6, r: 2 },
		path('M-10 4 L9 -8')
	],
	motor: [
		{ kind: 'circle', cx: 0, cy: 0, r: 14 },
		path('M-6 6 V-6 L0 2 L6 -6 V6'),
		path('M-22 0 H-14 M14 0 H22')
	],
	/** An NPN pulling its output down. */
	driver: [
		path('M-18 0 H-6 M-6 -10 V10 M-6 -4 L8 -11 V-15 M-6 4 L8 11 V15'),
		path('M8 11 L-1 10.5 L3 3.5 Z', true)
	]
} satisfies Record<string, Shape[]>;

const gates = (gate: GateKind, ids: string[], schmitt?: boolean) =>
	ids.map((id): [string, ChipMark] => [id, { gate, schmitt }]);
const words = (text: string, ids: string[]) => ids.map((id): [string, ChipMark] => [id, { text }]);
const drawn = (shape: keyof typeof SHAPES, ids: string[]) => ids.map((id): [string, ChipMark] => [id, { shape }]);

const MARKS: ReadonlyMap<string, ChipMark> = new Map([
	...gates('nand', ['7400', '7410', '7420', '7430', '4011', '4012', '4023']),
	...gates('nor', ['7402', '7427', '4001', '4002', '4025']),
	...gates('and', ['7408', '7411', '7421', '4081']),
	...gates('or', ['7432', '4071']),
	...gates('xor', ['7486', '4070']),
	...gates('xnor', ['74266', '4077']),
	...gates('not', ['7404', '4069', '4049']),
	...gates('buffer', ['4050']),
	...gates('not', ['7414', '40106'], true),
	...gates('nand', ['74132', '4093'], true),
	...words('D', ['7474', '4013']),
	...words('JK', ['7476', '4027', '7473', '74107', '74112']),
	...words('CTR', ['74161', '7490', '74163', '74193', '4017', '4040']),
	...words('SRG', ['74164', '74165', '74194', '74595']),
	...words('DEC', ['74138', '74139', '4028']),
	...words('ENC', ['74148']),
	...words('MUX', ['74151', '74157', '74153']),
	...words('7SEG', ['4511', '7447']),
	...words('Σ', ['74283']),
	...words('CMP', ['7485']),
	...drawn('tristate', ['74125', '74126', '74244']),
	...drawn('transceiver', ['74245']),
	...words('LAT', ['74373']),
	...words('REG', ['74374']),
	...drawn('timer', ['NE555']),
	...words('RAM', ['6116', '62256']),
	...words('ROM', ['28C16', '28C256']),
	...words('MCU', ['ATmega328P']),
	...drawn('opamp', ['LM358', 'LM324', 'TL072', 'TL074', 'LM741']),
	...drawn('comparator', ['LM393', 'LM339']),
	...drawn('switch', ['4066']),
	...drawn('motor', ['L293D']),
	...drawn('driver', ['ULN2003'])
]);

export const chipMark = (id: string): ChipMark | undefined => MARKS.get(id);

const INVERTED = new Set<GateKind>(['nand', 'nor', 'xnor', 'not']);

/** A gate's outline alone: at this size its leads are only clutter. */
function gateMark(gate: GateKind, boxed: boolean, or: string, schmitt: boolean): IconDrawing {
	const inverted = INVERTED.has(gate);
	const single = gate === 'not' || gate === 'buffer';
	const shapes: Shape[] = [];
	const labels: SymbolLabel[] = [];
	let nose: number;
	if (boxed) {
		nose = 14;
		shapes.push({ kind: 'rect', x: -16, y: -15, w: 30, h: 30 });
		const text = single
			? '1'
			: gate === 'and' || gate === 'nand'
				? '&'
				: gate === 'xor' || gate === 'xnor'
					? '=1'
					: or;
		labels.push({ x: -1, y: schmitt ? -5 : 1, text, size: schmitt ? 14 : 19 });
	} else if (single) {
		nose = 11;
		shapes.push(path('M-15 -15 L11 0 L-15 15 Z'));
	} else if (gate === 'and' || gate === 'nand') {
		nose = 14;
		shapes.push(path('M-17 -14 H0 A14 14 0 0 1 0 14 H-17 Z'));
	} else {
		// The second back is what makes one exclusive; the pair sits further right.
		const exclusive = gate === 'xor' || gate === 'xnor';
		const x = exclusive ? -13 : -17;
		nose = x + 31;
		shapes.push(path(`M${x} -14 Q${x + 10} 0 ${x} 14 Q${x + 22} 14 ${nose} 0 Q${x + 22} -14 ${x} -14 Z`));
		if (exclusive) shapes.push(path(`M${x - 6} -14 Q${x + 4} 0 ${x - 6} 14`));
	}
	if (inverted) shapes.push(bubble(nose + 3));
	// The hysteresis loop, which is all that sets a Schmitt input apart.
	if (schmitt) {
		const [x, y, w] = boxed ? [-1, 8, 7] : single ? [-7, 0, 5] : [-3, 0, 7];
		shapes.push(path(`M${x - w} ${y + 4} H${x + 2} V${y - 4} M${x - 2} ${y + 4} V${y - 4} H${x + w}`));
	}
	return { shapes, labels };
}

/** The icon, drawn to fill the 92 by 68 units the palette frames one in. */
export function chipIcon(chip: ChipDef, standard: 'ansi' | 'iec' | 'gost'): IconDrawing {
	const shapes: Shape[] = [
		{ kind: 'rect', x: -36, y: -22, w: 72, h: 44 },
		path('M-36 -6 A6 6 0 0 1 -36 6'),
		...[-24, -8, 8, 24].map((x) => path(`M${x} -30 V-22 M${x} 22 V30`))
	];
	const mark = chipMark(chip.id);
	if (!mark) return { shapes, labels: [] };
	if ('text' in mark) {
		// A little to the right of the middle, clear of the notch.
		return { shapes, labels: [{ x: 3, y: 1, text: mark.text, size: mark.text.length > 3 ? 18 : 22 }] };
	}
	if ('shape' in mark) return { shapes: [...shapes, ...SHAPES[mark.shape]], labels: [] };
	const gate = gateMark(mark.gate, standard !== 'ansi', standard === 'gost' ? '1' : '≥1', mark.schmitt === true);
	return { shapes: [...shapes, ...gate.shapes], labels: gate.labels };
}
