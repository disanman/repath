/**
 * The drawing as an SVG document.
 *
 * The same shapes the editor paints, written out as text instead of into a
 * canvas: one `<g>` per part, placed, turned and flipped exactly the way the
 * canvas places it, and one `<path>` per shape of its symbol. That order matters
 * — the paths are built in the part's own frame and the group carries the
 * placement — because it is what lets a flipped part come out flipped without a
 * second version of every symbol.
 *
 * What this is for: a picture that can be read. A screenshot has to be looked at
 * by something that can see; an SVG names every wire, every part and every value
 * in plain text, so an agent comparing a drawing with a netlist can do it by
 * reading, and a printer gets a vector file rather than a raster one.
 */

import {
	JUNCTION_RADIUS,
	labelPlacement,
	labelPosition,
	labelTagCentre,
	portNameCentre,
	printedLabels,
	probeLabelPlace
} from './draw';
import { LABEL_TAG, clippedName, netNameOf, type Instance, type Schematic } from './model';
import { junctionDots } from './nets';
import { instanceBounds, wireBounds } from './scene';
import { shapeToPathData, symbolGeometry, turnsApart } from './symbols';

export interface SvgOptions {
	/** Schematic units of blank space round the drawing. */
	margin?: number;
	/** The paper. Absent leaves the drawing on nothing, as a symbol sheet should. */
	background?: string;
	/** Everything drawn in one colour: wires, bodies, and text. */
	ink?: string;
	/** Whether the designators and values are printed. */
	labels?: boolean;
}

const DEFAULT_MARGIN = 20;
/**
 * Dark, because the common case is a file opened in a browser, a viewer or on
 * paper and most of those are light. Dark ink on nothing reads everywhere; light
 * ink on nothing reads as a blank page, which is what the first version of this
 * exported by default.
 */
const DEFAULT_INK = '#1a1a1a';
const WIRE_WIDTH = 1.5;
const SYMBOL_WIDTH = 1.5;

/** The numbers of an SVG with no floating-point dust, and no exponent. */
function n(value: number): string {
	const rounded = Math.round(value * 1000) / 1000;
	return String(rounded === 0 ? 0 : rounded);
}

/**
 * What XML 1.0 cannot hold at all, even as a character reference: most control
 * characters and a surrogate with no partner. A name pasted in from a terminal can
 * carry one, and one is enough to make a viewer refuse the whole file.
 */
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Text as XML, in content or in an attribute: a value may hold anything a person typed. */
function xml(text: string): string {
	return text
		.replace(NOT_XML, '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

/**
 * The group transform that places a part.
 *
 * Mirror first, then turn, matching `painter.placed` and `transformPoint`: a path
 * turned and then flipped is the reflection of the wrong axis.
 */
function placement(instance: Instance): string {
	const turn = instance.rotation ? ` rotate(${instance.rotation})` : '';
	const flip = instance.mirrored ? ' scale(-1 1)' : '';
	return `translate(${n(instance.x)} ${n(instance.y)})${turn}${flip}`;
}

/** The canvas names its alignments left, center and right; SVG start, middle and end. */
const ALIGN = { left: 'start', center: 'middle', right: 'end' } as const;

function text(
	content: string,
	at: { x: number; y: number },
	options: {
		size: number;
		ink: string;
		align?: 'start' | 'middle' | 'end';
		baseline?: 'bottom' | 'middle' | 'top';
		weight?: number;
	}
): string {
	const anchor = options.align ?? 'middle';
	// The canvas names the edge of the text box that sits on the point, and so
	// does SVG: bottom and top are the box's edges, not a baseline of the letters.
	const baseline =
		options.baseline === 'middle'
			? 'central'
			: options.baseline === 'top'
				? 'text-before-edge'
				: options.baseline === 'bottom'
					? 'text-after-edge'
					: 'auto';
	const weight = options.weight ? ` font-weight="${options.weight}"` : '';
	return `<text x="${n(at.x)}" y="${n(at.y)}" text-anchor="${anchor}" dominant-baseline="${baseline}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="${n(options.size)}"${weight} fill="${xml(options.ink)}">${xml(content)}</text>`;
}

/** The name a net label, a port or a probe wears, as text. */
function named(instance: Instance, ink: string): string[] {
	const size = 8;
	if (instance.kind === 'label') {
		const name = netNameOf(instance);
		return [text(clippedName(name ?? instance.name, LABEL_TAG.chars), labelTagCentre(instance), { size, ink })];
	}
	if (instance.kind === 'port') return [text(instance.name, portNameCentre(instance), { size, ink })];
	if (instance.kind === 'probe') {
		const place = probeLabelPlace(instance);
		return [
			text(String(instance.params.label ?? '') || instance.name, place.at, {
				size: 10,
				ink,
				align: ALIGN[place.align],
				baseline: place.baseline
			})
		];
	}
	return [];
}

/** Every part's symbol, as paths in its own frame, and its printed labels. */
function part(instance: Instance, options: Required<Pick<SvgOptions, 'ink' | 'labels'>>): string[] {
	const geometry = symbolGeometry(instance.kind, instance.params);
	// A part's turn and flip are carried by the group, except for the few symbols
	// whose marks must stay level on the page — those are built against both,
	// exactly as the canvas builds them, and the group places them again.
	const turn = turnsApart(geometry) ? instance.rotation : 0;
	const ink = xml(options.ink);
	const out: string[] = [`<g transform="${placement(instance)}">`];
	for (const shape of geometry.shapes) {
		const d = shapeToPathData(shape, turn, instance.mirrored === true);
		out.push(
			shape.fill
				? `<path d="${d}" fill="${ink}" stroke="none"/>`
				: `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${n(SYMBOL_WIDTH)}" stroke-linecap="round" stroke-linejoin="round"/>`
		);
	}
	out.push('</g>');

	// Symbol text is placed by the turn but printed upright, as on the canvas.
	for (const label of geometry.labels) {
		const at = labelPosition(label, instance.rotation, instance.mirrored);
		const run = labelPlacement(label.anchor, instance.rotation, instance.mirrored);
		out.push(
			text(label.text, { x: instance.x + at.x, y: instance.y + at.y }, {
				size: label.size ?? 11,
				ink: options.ink,
				align: ALIGN[run.align],
				baseline: run.baseline
			})
		);
	}
	// The names the canvas writes in place of the printed labels: a net label's
	// name in its tag, a port's in its flag, a probe's beyond its ring.
	if (options.labels) out.push(...named(instance, options.ink));
	return out;
}

/**
 * The drawing, as an SVG file.
 *
 * Takes a drawing rather than the editor, so a block's inside can be exported as
 * readily as the sheet, and so the whole thing can be written from plain data.
 */
export function toSVG(schematic: Schematic, options: SvgOptions = {}): string {
	const margin = options.margin ?? DEFAULT_MARGIN;
	const ink = options.ink ?? DEFAULT_INK;
	const wireInk = xml(ink);
	const withLabels = options.labels ?? true;

	// The drawing's own bounds, parts and wires together. A part's symbol reaches
	// a little past its body, so the margin has to be generous enough for the last
	// label beside it.
	let minX = 0;
	let minY = 0;
	let maxX = 0;
	let maxY = 0;
	let any = false;
	const grow = (x: number, y: number) => {
		if (!any) {
			any = true;
			minX = maxX = x;
			minY = maxY = y;
			return;
		}
		minX = Math.min(minX, x);
		maxX = Math.max(maxX, x);
		minY = Math.min(minY, y);
		maxY = Math.max(maxY, y);
	};
	for (const instance of schematic.instances) {
		const box = instanceBounds(instance);
		grow(box.x, box.y);
		grow(box.x + box.w, box.y + box.h);
	}
	for (const wire of schematic.wires) {
		const box = wireBounds(wire);
		grow(box.x, box.y);
		grow(box.x + box.w, box.y + box.h);
	}

	// Text is placed by its anchor and runs for as long as it is, so a drawing
	// bounded by its parts alone loses the designator of the part at the edge —
	// "Q2" half past the right side of the file. Rough advances are enough here: a
	// character of this monospace face is about six tenths of the font size,
	// whatever is being said.
	const printed = withLabels ? printedLabels(schematic) : new Map();
	const growText = (at: { x: number; y: number }, content: string, size: number, align = 'middle') => {
		const run = content.length * size * 0.62;
		// An em of slack each way: the estimate above is an advance, not a glyph,
		// and the last designator on the sheet being cut in half by the edge of the
		// file is exactly the sort of thing nobody notices until it is printed.
		const from = align === 'end' ? at.x - run : align === 'middle' ? at.x - run / 2 : at.x;
		grow(from - size * 0.5, at.y - size);
		grow(from + run + size * 0.5, at.y + size * 0.3);
	};
	for (const instance of schematic.instances) {
		for (const label of symbolGeometry(instance.kind, instance.params).labels) {
			const at = labelPosition(label, instance.rotation, instance.mirrored);
			const run = labelPlacement(label.anchor, instance.rotation, instance.mirrored);
			growText({ x: instance.x + at.x, y: instance.y + at.y }, label.text, label.size ?? 11, ALIGN[run.align]);
		}
		if (!withLabels) continue;
		if (instance.kind === 'probe') {
			const place = probeLabelPlace(instance);
			growText(place.at, String(instance.params.label ?? '') || instance.name, 10, ALIGN[place.align]);
		}
		for (const label of printed.get(instance.id) ?? []) {
			growText(label.at, label.text, 10, label.align === 'left' ? 'start' : 'middle');
		}
	}

	const left = (any ? minX : 0) - margin;
	const top = (any ? minY : 0) - margin;
	const width = (any ? maxX - minX : 0) + margin * 2;
	const height = (any ? maxY - minY : 0) + margin * 2;

	const body: string[] = [];
	if (options.background) {
		body.push(
			`<rect x="${n(left)}" y="${n(top)}" width="${n(width)}" height="${n(height)}" fill="${xml(options.background)}"/>`
		);
	}

	// Wires under the parts, as on the canvas: a symbol cuff sits over the wire it
	// ends on, and the other way round reads as a gap.
	for (const wire of schematic.wires) {
		const points = wire.points.map((p) => `${n(p.x)},${n(p.y)}`).join(' ');
		body.push(
			`<polyline points="${points}" fill="none" stroke="${wireInk}" stroke-width="${n(WIRE_WIDTH)}" stroke-linecap="round" stroke-linejoin="round"/>`
		);
	}

	// A dot wherever a wire stops partway along another, or three ends meet: the
	// canvas draws them from the same list, and without them a crossing and a
	// junction are the same picture, which is a different circuit on paper.
	for (const dot of junctionDots(schematic)) {
		body.push(`<circle cx="${n(dot.x)}" cy="${n(dot.y)}" r="${n(JUNCTION_RADIUS)}" fill="${wireInk}"/>`);
	}

	for (const instance of schematic.instances) {
		body.push(...part(instance, { ink, labels: withLabels }));
	}

	if (withLabels) {
		for (const instance of schematic.instances) {
			for (const label of printed.get(instance.id) ?? []) {
				body.push(
					text(label.text, label.at, {
						size: 10,
						ink,
						// The canvas names them center/left; SVG wants middle/start for
						// the same two places.
						align: label.align === 'left' ? 'start' : 'middle',
						baseline: label.baseline,
						weight: label.strong ? 600 : undefined
					})
				);
			}
		}
	}

	// A `viewBox` in schematic units and a matching pixel size at 1:1, so the file
	// opens in a browser or a drawing tool at the size it was drawn at.
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" viewBox="${n(left)} ${n(top)} ${n(width)} ${n(height)}">`,
		'<title>repath circuit</title>',
		...body,
		'</svg>',
		''
	].join('\n');
}

