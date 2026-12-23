/**
 * What is printed on the parts themselves, all on one sheet: a battery's
 * label and the characters of its voltage, the digits of a capacitor's code, a
 * chip's number. The regions are here, plain numbers; `print.ts` paints them.
 */

import { formatWithUnit } from '../../units';
import type { PieceTexture } from './pieces';

/** The texture they are painted on, once for every part. */
export const LABELS = 'labels';

/** The sheet's side, in pixels, and where each label is on it: left, top, width, height. */
export const LABEL_SHEET = 1024;
export const LABEL_BOX = {
	/** A battery's side that looks up, and the one along the table, which is two bands of colour. As wide as each other. */
	batteryTop: [8, 8, 922, 482],
	batterySide: [8, 506, 922, 40],
	/** The characters a battery's voltage is set in, two rows of eight. */
	volts: [8, 562, 1008, 254],
	/** The digits 0 to 9, side by side. */
	digits: [8, 824, 640, 96],
	/** The top of an Uno's chip. */
	chip: [8, 936, 640, 80]
} as const satisfies Record<string, readonly [number, number, number, number]>;

const region = (x: number, y: number, w: number, h: number): PieceTexture['region'] =>
	[x / LABEL_SHEET, y / LABEL_SHEET, (x + w) / LABEL_SHEET, (y + h) / LABEL_SHEET];

export function label(name: keyof typeof LABEL_BOX): PieceTexture {
	const [x, y, w, h] = LABEL_BOX[name];
	return { name: LABELS, region: region(x, y, w, h) };
}

/** The characters of a voltage, in the order they are on the sheet, and how wide each is set, in ems. */
export const VOLTS: readonly (readonly [string, number])[] = [
	...[...'0123456789'].map((digit) => [digit, 0.6] as const),
	['.', 0.3],
	['V', 0.68],
	['m', 0.9],
	['k', 0.6],
	['M', 0.88],
	['µ', 0.62]
];
const VOLTS_COLUMNS = 8;
/** An em on the sheet, in pixels: the widest character fills its cell. */
export const VOLTS_EM = 140;

/** The middle of a character's cell on the sheet, and the cell's height. */
export function voltsCell(index: number): { x: number; y: number; h: number } {
	const [x, y, w, h] = LABEL_BOX.volts;
	const cell = { w: w / VOLTS_COLUMNS, h: h / Math.ceil(VOLTS.length / VOLTS_COLUMNS) };
	return {
		x: x + ((index % VOLTS_COLUMNS) + 0.5) * cell.w,
		y: y + (Math.floor(index / VOLTS_COLUMNS) + 0.5) * cell.h,
		h: cell.h
	};
}

/** One character of a line of print: where its middle is along the line, from the line's middle, and its size, in ems. */
export interface Glyph {
	character: string;
	along: number;
	width: number;
	height: number;
	texture: PieceTexture;
}

/**
 * A battery's voltage as it is printed on one, `9V` or `1.5V`. Null for one
 * the sheet has no characters for: nothing is printed rather than a part of it.
 */
export function voltageGlyphs(volts: number): { width: number; glyphs: Glyph[] } | null {
	const text = formatWithUnit(volts, 'V').replace(' ', '');
	const glyphs: Glyph[] = [];
	let width = 0;
	for (const character of text) {
		const index = VOLTS.findIndex(([known]) => known === character);
		if (index < 0) return null;
		const wide = VOLTS[index][1];
		const { x, y, h } = voltsCell(index);
		const across = wide * VOLTS_EM;
		glyphs.push({
			character,
			along: width + wide / 2,
			width: wide,
			height: h / VOLTS_EM,
			texture: { name: LABELS, region: region(x - across / 2, y - h / 2, across, h) }
		});
		width += wide;
	}
	for (const glyph of glyphs) glyph.along -= width / 2;
	return { width, glyphs };
}

/** One digit of the row. */
export function digitLabel(digit: number): PieceTexture {
	const [x, y, w, h] = LABEL_BOX.digits;
	return { name: LABELS, region: region(x + (digit * w) / 10, y, w / 10, h) };
}

/**
 * The three digits printed on a ceramic capacitor: two of the value in
 * picofarads, then how many zeros follow, so 104 is 100 nF. Two digits alone
 * under 100 pF. Null for a value three digits cannot say: nothing is printed
 * rather than something near it.
 */
export function capacitorCode(farads: number): string | null {
	const picofarads = farads * 1e12;
	if (!Number.isFinite(picofarads) || picofarads < 9.95) return null;
	let zeros = Math.floor(Math.log10(picofarads) + 1e-9) - 1;
	let digits = Math.round(picofarads / 10 ** zeros);
	if (digits >= 100) {
		digits = Math.round(digits / 10);
		zeros += 1;
	}
	// The room is for the arithmetic only: 100.4 nF is not 104.
	if (zeros > 7 || Math.abs(digits * 10 ** zeros - picofarads) > 1e-6 * picofarads) return null;
	return zeros === 0 ? String(digits) : `${digits}${zeros}`;
}
