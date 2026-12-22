/**
 * Whether this browser can draw the board in 3D, asked before the 3D code is
 * downloaded: the answer decides whether it is asked for at all.
 *
 * Not in `three/`, and with no import from it: this is in the first download,
 * the renderer is not.
 */

import { t } from '../i18n';

/**
 * - `none`: no WebGL2 context is given.
 * - `software`: one is given, drawn by the processor and not by a GPU.
 * - `hardware`: anything else.
 */
export type Probe = 'hardware' | 'software' | 'none';

/** The part of a canvas the probe uses, so a test can stand in for one. */
export interface ProbeCanvas {
	getContext(kind: 'webgl2', attributes?: { failIfMajorPerformanceCaveat?: boolean }): unknown;
}

/** Renderers that are software, by a part of the name they report. */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i;

/** The parts of a WebGL2 context the probe reads. */
interface ProbeContext {
	getExtension(name: string): { UNMASKED_RENDERER_WEBGL: number } | null;
	getParameter(name: number): unknown;
	RENDERER: number;
}

/**
 * Ask for a context and look at what gives it. `make` gives a new canvas each
 * time: a canvas that has given one kind of context never gives another.
 *
 * The renderer's name is read as well as the caveat flag because the flag
 * alone is not enough: headless Chromium on SwiftShader gives a context even
 * with `failIfMajorPerformanceCaveat`.
 */
export function probeWebGL(make: () => ProbeCanvas): Probe {
	let context: ProbeContext | null;
	try {
		context = make().getContext('webgl2') as ProbeContext | null;
	} catch {
		return 'none';
	}
	if (!context) return 'none';
	try {
		if (!make().getContext('webgl2', { failIfMajorPerformanceCaveat: true })) return 'software';
		const info = context.getExtension('WEBGL_debug_renderer_info');
		const name = String(context.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : context.RENDERER) ?? '');
		if (SOFTWARE.test(name)) return 'software';
	} catch {
		// A context that cannot say what it is still draws.
	}
	return 'hardware';
}

let known: Probe | null = null;

/** The probe for this browser, made once: each one costs a context, and a browser allows few. */
export function webglProbe(): Probe {
	if (known) return known;
	if (typeof document === 'undefined') return 'none';
	known = probeWebGL(() => document.createElement('canvas'));
	return known;
}

/** How many of its pixels a processor draws the board with, across and down. */
const SOFTWARE_RATIO = 0.7;

/**
 * The pixels the 3D board is drawn with for each CSS pixel. With no GPU the
 * cost of a frame is all in its pixels, so there it has half as many: softer,
 * and twice as quick to turn. It is the same picture, not a plainer one.
 */
export function drawnRatio(probe: Probe, devicePixelRatio: number): number {
	return probe === 'software' ? Math.min(devicePixelRatio, 1) * SOFTWARE_RATIO : devicePixelRatio;
}

/** Why 3D is not offered, or what to know before choosing it; null with nothing to say. */
export function probeNote(probe: Probe): string | null {
	if (probe === 'none') return t('3D needs WebGL2. This browser has none.');
	if (probe === 'software') return t('3D is slow on this device.');
	return null;
}
