/**
 * The colours only a solid part needs: metals, and the plastics the flat view
 * draws as a line or not at all. Colours both views share are in
 * `colours.ts`; a value or a polarity is never coloured from here.
 */

/** A colour as red, green and blue, 0 to 255; null for one that is neither `#rgb`, `#rrggbb` nor `rgb()`. */
export function parseColour(colour: string): [number, number, number] | null {
	const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim());
	if (hex) {
		const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join('') : hex[1];
		return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as [number, number, number];
	}
	const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/i.exec(colour.trim());
	return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** A colour part of the way to another; the first as it is where either cannot be read. */
export function mixColour(from: string, to: string, amount: number): string {
	const a = parseColour(from);
	const b = parseColour(to);
	if (!a || !b) return from;
	const part = (i: number) =>
		Math.round(a[i] + (b[i] - a[i]) * amount)
			.toString(16)
			.padStart(2, '0');
	return `#${part(0)}${part(1)}${part(2)}`;
}

export const INKS = {
	/** A tinned leg, the shell of a socket, a can. */
	tin: '#d5d8dd',
	steel: '#bfc4cb',
	/** The plating of a header's pin and of a pad. */
	gold: '#dcb863',
	/** The foam a breadboard stands on. */
	foam: '#b9b6a6',
	/** The black of a battery's end, a socket under a chip, an insert. */
	black: '#1a1c20',
	/** The white insert of a USB socket. */
	insert: '#e8e8e4',
	/** Ceramic: a small capacitor on a circuit board. */
	ceramic: '#b59a74'
} as const;
