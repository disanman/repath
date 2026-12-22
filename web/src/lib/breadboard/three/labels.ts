/**
 * What is printed on the parts themselves, all on one sheet: a battery's
 * label, the digits of a capacitor's code, a chip's number. The regions are
 * here, plain numbers; `print.ts` paints them.
 */

import type { PieceTexture } from './pieces';

/** The texture they are painted on, once for every part. */
export const LABELS = 'labels';

/** The sheet's side, in pixels, and where each label is on it: left, top, width, height. */
export const LABEL_SHEET = 1024;
export const LABEL_BOX = {
	/** A battery's side that looks up, and the one along the table. As wide as each other. */
	batteryTop: [8, 8, 922, 482],
	batterySide: [8, 506, 922, 302],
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
