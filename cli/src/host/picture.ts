/** Pictures of circuits, as PNG. */

import { fileURLToPath } from 'node:url';
import type { Circuit } from '../core/circuit';
import { pictureOf } from '../core/drawing';
import { refuse } from '../core/faults';

export interface Picture {
	png: Buffer;
	width: number;
	height: number;
}

/** The app's font, copied beside the program. Its name is the one the app asks for. */
const FONT = fileURLToPath(new URL('./geist-mono.woff2', import.meta.url));

type Canvas = typeof import('@napi-rs/canvas');
let ready: Promise<Canvas> | undefined;

/**
 * The canvas is a program of its own, for each kind of computer: it is not in our
 * file, and it is loaded only by those who ask for a picture.
 */
async function loadCanvas(font: string): Promise<Canvas> {
	const canvas = await import('@napi-rs/canvas');
	canvas.GlobalFonts.registerFromPath(font, 'Geist Mono Variable');
	// The drawing code makes paths as a browser does.
	Object.assign(globalThis, { Path2D: canvas.Path2D });
	return canvas;
}

export async function draw(circuit: Circuit, size: { width: number; height: number }, font = FONT): Promise<Picture> {
	let canvas: Canvas;
	try {
		canvas = await (ready ??= loadCanvas(font));
	} catch {
		ready = undefined;
		return refuse({
			code: 'no_canvas',
			message: 'Pictures need the package @napi-rs/canvas, which is not installed here. Read the circuit with read_circuit instead.'
		});
	}
	const page = pictureOf(circuit, size);
	const sheet = canvas.createCanvas(page.width, page.height);
	page.paint(sheet.getContext('2d') as unknown as CanvasRenderingContext2D);
	return { png: await sheet.encode('png'), width: page.width, height: page.height };
}
