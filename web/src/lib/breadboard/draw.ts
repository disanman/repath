/**
 * The breadboard drawn flat from above: the boards, the Uno beside them, the
 * jumpers and the parts, and on a layer of its own the run shown on them.
 *
 * The board and the parts have the colours they have on a desk, whatever the
 * theme: a white board, red and blue rail lines, a resistor's bands. What the
 * editor adds to them — a net lit on hover, a net a failed solve blames, a
 * mistake on the board — is in the theme's colours, as on the schematic.
 */

import type { Rect, Vec2 } from '../canvas/geometry';
import type { Painter } from '../canvas/painter';
import { voltageColour } from '../schematic/animate';
import { labelPlacement, labelPosition, symbolPaths, type SymbolPaths, type Theme } from '../schematic/draw';
import { CHAR, CRACK, drawBoardLights, drawFace, drawLight, writeSpeed } from '../schematic/dynamic';
import { MOTOR_KIND } from '../schematic/motor';
import type { LcdFrame } from '../schematic/lcd';
import { ledColour, ledInk, lightLevel, type Burnout } from '../schematic/led';
import type { MatrixFrame } from '../schematic/max7219';
import { chipOf, type Instance, type Point, type Schematic } from '../schematic/model';
import type { ServoFrame } from '../schematic/servo';
import { boardSymbol, symbolGeometry } from '../schematic/symbols';
import { formatWithUnit } from '../units';
import { BAND_INK, resistorBands, type BandColour } from './bands';
import { COLUMNS, HOLES, PITCH, STRIPS, holeOffset, stripOf, type Board, type Strip } from './board';
import { diodeCase } from './diode';
import { footprintOf } from './footprints';
import { holeKey, type Breadboard, type Jumper, type LegEnd, type Placement } from './lower';
import { stripKey, type BoardMistake } from './mistakes';
import { holderShape, moduleOf, type Module } from './modules';
import { BOARD_COLOURS, HOLE_SIZE, JUMPER_INK } from './colours';
import { paintBoardPrint } from './print';
import { BATTERY_BODY, BOARD_BODY, batterySnaps, endPoint, type Table } from './table';
import { segmentDistance, type Body } from './edit';

export { BOARD_COLOURS, HOLE_SIZE, JUMPER_INK };

export interface BreadboardView {
	schematic: Schematic;
	breadboard: Breadboard;
	table: Table;
	theme: Theme;
	/** Every hole and socket, by `holeKey`, to its net. */
	holeNet: ReadonlyMap<string, number>;
	/** The net lit as one: the one under the pointer, or an entry hovered elsewhere. */
	hoverNet: number | null;
	/** What the last failed solve blames. */
	faultNets: ReadonlySet<number>;
	faultParts: ReadonlySet<string>;
	/** Parts and jumpers selected, by id: outlined in the theme's accent. */
	selection?: ReadonlySet<string>;
	/** The mistakes on the board: their strips, parts and jumpers marked. */
	mistakes?: readonly BoardMistake[];
	/** The mistake whose entry is under the pointer, by its id: marked in the accent. */
	hoverMistake?: string | null;
}

/** The run at the instant shown, for the live layer. */
export interface LiveBoard {
	netVoltage: ReadonlyMap<number, number>;
	voltageRange: { lo: number; hi: number };
	/** Nets at no particular potential, left untinted as the schematic leaves their wires. */
	floating: ReadonlySet<number>;
	instanceCurrent: ReadonlyMap<string, number>;
	segmentCurrent: ReadonlyMap<string, number>;
	burnouts: ReadonlyMap<string, Burnout>;
	time: number;
	/** What the LCDs, the LED matrices and the servos of the run have shown, by name. */
	displays: ReadonlyMap<string, readonly LcdFrame[]>;
	matrices: ReadonlyMap<string, readonly MatrixFrame[]>;
	servos: ReadonlyMap<string, readonly ServoFrame[]>;
	/** Push buttons held down at this instant. */
	pressed: ReadonlySet<string>;
	showVoltage: boolean;
	showLight: boolean;
}

/** A resistor's body, and the gap between the legs it needs to lie flat. */
const RESISTOR = { length: 2 * PITCH, width: 0.7 * PITCH };
/** An LED's dome, 5 mm across, a little less so the holes by it still show. */
const LED_RADIUS = 0.55 * PITCH;
const DISC_RADIUS = 0.5 * PITCH;
/** How far a push button's body reaches past its legs. */
const BUTTON_PAD = 0.3 * PITCH;

/** Screen pixels for a width in world units, since the painter strokes in pixels. */
const px = (painter: Painter, world: number) => world * painter.viewport.scale;

/** A diode's case, in the table's units. */
function diodeSize(instance: Instance) {
	const { length, radius, ...colours } = diodeCase(instance);
	return { length: (length / 2.54) * PITCH, radius: (radius / 2.54) * PITCH, ...colours };
}

/** Where a part's legs are drawn, in its footprint's order; null if any is in a hole not on the table. */
export function legPoints(table: Table, placement: Placement, instance: Instance): Point[] | null {
	const footprint = footprintOf(instance.kind);
	if (!footprint) return null;
	const points: Point[] = [];
	for (const leg of footprint.legs) {
		const end: LegEnd | undefined = placement.legs[leg.name];
		const at = end && endPoint(table, end);
		if (!at) return null;
		points.push(at);
	}
	return points;
}

/** Where a two-legged part's body is: halfway between its legs. */
function middle(a: Point, b: Point): Point {
	return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** The table under the boards: plain, with no grid. */
export function drawTable(painter: Painter, theme: Theme, visible: Rect): void {
	painter.rect(visible, { color: theme.background });
}

/** The boards, the Uno, the jumpers and the parts. */
export function drawBreadboard(painter: Painter, view: BreadboardView): void {
	for (const board of view.breadboard.boards) drawBoard(painter, view, board);
	for (const [id, at] of view.table.holders) {
		const instance = view.schematic.instances.find((i) => i.id === id);
		if (instance) drawHolder(painter, view, instance, at);
	}
	for (const jumper of view.breadboard.jumpers) drawJumper(painter, view, jumper);
	const instances = new Map(view.schematic.instances.map((i) => [i.id, i] as const));
	for (const placement of view.breadboard.placements) {
		const instance = instances.get(placement.part);
		if (instance) drawPart(painter, view, placement, instance);
	}
	if (!view.selection?.size) return;
	const placements = new Map(view.breadboard.placements.map((p) => [p.part, p] as const));
	for (const id of view.selection) {
		const instance = instances.get(id);
		const body = instance && partBody(view.table, placements.get(id), instance);
		if (!body) continue;
		const pad = 0.2 * PITCH;
		const { x, y, w, h } = body.bounds;
		painter.rect({ x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad }, undefined, {
			color: view.theme.accent,
			width: 1.5,
			dash: [4, 3]
		});
	}
}

/** What the mistakes that `has` picks are marked in: the accent for the one hovered, else the warning colour. */
function mistakeColour(view: BreadboardView, has: (mistake: BoardMistake) => boolean): string | null {
	let colour: string | null = null;
	for (const mistake of view.mistakes ?? []) {
		if (!has(mistake)) continue;
		if (mistake.id === view.hoverMistake) return view.theme.accent;
		colour = view.theme.warn;
	}
	return colour;
}

/**
 * What a strip is drawn in where the editor marks it, by its net and its
 * `stripKey`: lit on hover, blamed by a failed solve, or named by a mistake.
 */
function marked(view: BreadboardView, net: number | undefined, strip: string): string | null {
	if (net !== undefined && net === view.hoverNet) return view.theme.accent;
	const mistake = mistakeColour(view, (m) => m.strips.includes(strip));
	if (mistake === view.theme.accent) return mistake;
	if (net !== undefined && view.faultNets.has(net)) return view.theme.danger;
	return mistake;
}

/** What a part or a jumper is outlined in: blamed by a failed solve, or named by a mistake. */
function partMark(view: BreadboardView, id: string): string | null {
	const mistake = mistakeColour(view, (m) => m.marks.includes(id));
	if (mistake === view.theme.accent) return mistake;
	return view.faultParts.has(id) ? view.theme.danger : mistake;
}

function drawBoard(painter: Painter, view: BreadboardView, board: Board): void {
	const at = (x: number, y: number): Vec2 => ({ x: board.x + x * PITCH, y: board.y + y * PITCH });
	painter.rect(
		{ ...BOARD_BODY, x: board.x + BOARD_BODY.x, y: board.y + BOARD_BODY.y },
		{ color: BOARD_COLOURS.plastic },
		{ color: BOARD_COLOURS.edge, width: 1 }
	);
	// The channel a chip straddles, between e and f.
	const channel = at(-0.5, 8.15);
	painter.rect({ x: channel.x, y: channel.y, w: COLUMNS * PITCH, h: 0.7 * PITCH }, { color: BOARD_COLOURS.channel });

	paintBoardPrint(painter, board, { maxSize: 12 });

	// A marked strip is outlined whole: what is connected to this, or what is wrong.
	const colours = new Map<string, string>();
	for (const strip of STRIPS) {
		const colour = marked(view, view.holeNet.get(holeKey(board.id, strip.holes[0])), stripKey(board.id, strip.name));
		if (!colour) continue;
		outlineStrip(painter, board, strip, colour);
		for (const hole of strip.holes) colours.set(hole, colour);
	}

	const half = HOLE_SIZE / 2;
	for (const name of HOLES) {
		const offset = holeOffset(name)!;
		const colour = colours.get(name) ?? BOARD_COLOURS.hole;
		painter.rect(
			{ x: board.x + offset.x - half, y: board.y + offset.y - half, w: HOLE_SIZE, h: HOLE_SIZE },
			{ color: colour }
		);
	}
}

const STRIP_BY_NAME = new Map(STRIPS.map((strip) => [strip.name, strip] as const));
/** The strip each hole is in, by name. */
const STRIP_OF = new Map(STRIPS.flatMap((strip) => strip.holes.map((hole) => [hole, strip.name] as const)));

function outlineStrip(painter: Painter, board: Board, strip: Strip, colour: string, width = 1.5): void {
	const first = holeOffset(strip.holes[0])!;
	const last = holeOffset(strip.holes[strip.holes.length - 1])!;
	const pad = 0.42 * PITCH;
	const x = board.x + Math.min(first.x, last.x) - pad;
	const y = board.y + Math.min(first.y, last.y) - pad;
	painter.rect(
		{ x, y, w: Math.abs(last.x - first.x) + 2 * pad, h: Math.abs(last.y - first.y) + 2 * pad },
		undefined,
		{ color: colour, width }
	);
}

/**
 * Mark where an end would go, while a part or a jumper is being dragged: the
 * whole strip a hole is in, so where it connects is seen before it is let go,
 * or the socket alone. `colour` is the theme's accent, or its danger colour
 * for a hole that would refuse it.
 */
export function markEnd(painter: Painter, view: BreadboardView, end: LegEnd, colour: string): void {
	const at = endPoint(view.table, end);
	if (!at || !('on' in end)) return;
	const board = view.breadboard.boards.find((b) => b.id === end.on);
	const strip = board && STRIP_BY_NAME.get(stripOf(end.hole) ?? '');
	if (board && strip) outlineStrip(painter, board, strip, colour, 2);
	const half = HOLE_SIZE;
	painter.rect({ x: at.x - half, y: at.y - half, w: 2 * half, h: 2 * half }, undefined, { color: colour, width: 2 });
}

const modulePathsByKind = new Map<string, SymbolPaths>();

/** A module's own drawing, the size it is beside a board: made once. */
function modulePaths(kind: string, module: Module): SymbolPaths {
	const known = modulePathsByKind.get(kind);
	if (known) return known;
	const stroke = new Path2D();
	const fill = new Path2D();
	for (const shape of boardSymbol(module).shapes) {
		if (shape.kind === 'path') (shape.fill ? fill : stroke).addPath(new Path2D(shape.d));
	}
	const paths = { stroke, fill, hasFill: true };
	modulePathsByKind.set(kind, paths);
	return paths;
}

/**
 * What the modules beside the board show, at the instant shown: with no run,
 * a servo's horn where every servo starts.
 */
export function drawModules(painter: Painter, view: BreadboardView, live: LiveBoard | null): void {
	const instances = new Map(view.schematic.instances.map((i) => [i.id, i] as const));
	for (const [id, at] of view.table.holders) {
		const instance = instances.get(id);
		const face = instance && moduleOf(instance.kind)?.face;
		if (!instance || !face) continue;
		if (instance.kind === MOTOR_KIND) {
			// Text is placed on the screen and not in a part's frame, so it is told its own size.
			const sensed = live?.segmentCurrent.get(`${id}:speed`);
			if (sensed !== undefined) writeSpeed(painter, sensed, { x: at.x + face.x, y: at.y + face.y }, 'center', view.theme.symbol, face.scale);
			continue;
		}
		const faces = {
			displays: live?.displays ?? new Map(),
			matrices: live?.matrices,
			servos: live?.servos ?? new Map(),
			time: live?.time ?? 0,
			ink: view.theme.symbol,
			selection: new Set<string>(),
			selectionColour: view.theme.accent
		};
		painter.enlarged({ x: at.x + face.x, y: at.y + face.y }, face.scale, () =>
			drawFace(painter, faces, { ...instance, x: 0, y: 0, rotation: 0, mirrored: false })
		);
	}
}

/** A part that holds sockets: an Uno's board art as the schematic draws it, unturned, or a module's own. */
function drawHolder(painter: Painter, view: BreadboardView, instance: Instance, at: Point): void {
	const { theme } = view;
	const scale = painter.viewport.scale;
	const colour = partMark(view, instance.id) ?? theme.symbol;
	const module = moduleOf(instance.kind);
	const paths = module ? modulePaths(instance.kind, module) : symbolPaths(instance.kind, instance.params, 0);
	painter.transformed(at, 0, () => {
		painter.strokePath(paths.stroke, { color: colour, width: 1.5 });
		if (paths.hasFill) painter.fillPath(paths.fill, { color: colour });
	});
	const { labels } = module ? boardSymbol(module) : symbolGeometry(instance.kind, instance.params);
	for (const label of labels) {
		const place = labelPosition(label, 0);
		painter.text(
			label.text,
			{ x: at.x + place.x, y: at.y + place.y },
			{ size: Math.min((label.size ?? 11) * scale, 15), color: colour, ...labelPlacement(label.anchor, 0), minSize: 7 }
		);
	}
	if (module) drawName(painter, instance.name, { x: at.x, y: at.y + module.body.y - 0.6 * PITCH }, colour);
	for (const [key, socket] of view.table.holes) {
		if (!key.startsWith(`${instance.id}:`)) continue;
		const lit = marked(view, view.holeNet.get(key), key);
		if (lit) painter.rect({ x: socket.x - 4, y: socket.y - 4, w: 8, h: 8 }, { color: lit });
	}
}

function drawJumper(painter: Painter, view: BreadboardView, jumper: Jumper): void {
	const from = endPoint(view.table, jumper.from);
	const to = endPoint(view.table, jumper.to);
	if (!from || !to) return;
	const points = [from, ...(jumper.bends ?? []), to];
	const net = [jumper.from, jumper.to]
		.map((end) => ('on' in end ? view.holeNet.get(holeKey(end.on, end.hole)) : undefined))
		.find((n) => n !== undefined);
	// The selection is a halo of its own, so a fault's colour on the jumper still shows.
	if (view.selection?.has(jumper.id)) painter.polyline(points, { color: view.theme.accent, width: px(painter, 10.5) });
	// Lit with its net on hover, named by a mistake, or on a net a failed solve blames.
	const blamed = net !== undefined && view.faultNets.has(net) ? view.theme.danger : null;
	const lit = net !== undefined && net === view.hoverNet ? view.theme.accent : (partMark(view, jumper.id) ?? blamed);
	painter.polyline(points, { color: lit ?? '#15181d', width: px(painter, lit ? 7.5 : 6.5) });
	painter.polyline(points, { color: JUMPER_INK[jumper.colour], width: px(painter, 4.5) });
	for (const end of [from, to]) painter.circle(end, 2.2, { color: BOARD_COLOURS.leg });
}

function drawLegs(painter: Painter, from: Point, to: readonly Point[]): void {
	for (const end of to) painter.line(from, end, { color: BOARD_COLOURS.leg, width: px(painter, 1.6) });
	for (const end of to) painter.circle(end, 1.8, { color: BOARD_COLOURS.leg });
}

/** A part's name, printed beside its body on the board. */
function drawName(painter: Painter, text: string, at: Point, colour: string = BOARD_COLOURS.ink): void {
	const scale = painter.viewport.scale;
	painter.text(text, at, { size: Math.min(9 * scale, 13), color: colour, baseline: 'middle', minSize: 6, weight: '600' });
}

/** A part drawn over its legs: also what a part being placed or dragged is drawn as. */
export function drawPart(painter: Painter, view: BreadboardView, placement: Placement, instance: Instance): void {
	const legs = legPoints(view.table, placement, instance);
	if (!legs) return;
	const fault = partMark(view, instance.id);
	switch (instance.kind) {
		case 'resistor':
		case 'capacitor':
		case 'diode':
		case 'led':
			return drawTwoLegs(painter, instance, legs[0], legs[1], fault);
		case 'battery':
			return drawBattery(painter, view, instance, legs[0], legs[1], fault);
		case 'pushbutton':
			return drawButton(painter, instance, legs, fault);
		case 'potentiometer':
			return drawPot(painter, instance, legs, fault);
		case 'temperature':
			return drawTo92(painter, instance, String(instance.params.part), legs, fault);
		case 'npn':
		case 'pnp':
		case 'nmos':
			return drawTo92(painter, instance, instance.kind.toUpperCase(), legs, fault);
	}
}

/** A resistor, a diode, an LED or a capacitor: a body between two legs. */
function drawTwoLegs(painter: Painter, instance: Instance, a: Point, b: Point, fault: string | null): void {
	const span = Math.hypot(b.x - a.x, b.y - a.y);
	const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
	const mid = middle(a, b);
	// Off to one side of the legs, square to them, so the name is not on the body.
	const normal = span > 0 ? { x: -(b.y - a.y) / span, y: (b.x - a.x) / span } : { x: 0, y: -1 };
	let reach = DISC_RADIUS;

	if (instance.kind === 'resistor') {
		// Shorter than its body, it stands up on its first leg.
		const standing = span < RESISTOR.length + 0.2 * PITCH;
		const body = standing ? a : mid;
		drawLegs(painter, body, standing ? [b] : [a, b]);
		const length = standing ? RESISTOR.width : RESISTOR.length;
		reach = standing ? RESISTOR.width / 2 : RESISTOR.width / 2 + 2;
		painter.transformed(body, angle, () => {
			const r = RESISTOR.width / 2;
			const ink = { color: BOARD_COLOURS.resistor };
			if (standing) {
				painter.circle({ x: 0, y: 0 }, r, ink, { color: fault ?? '#9b8a68', width: 1 });
				return;
			}
			painter.rect({ x: -length / 2 + r, y: -r, w: length - 2 * r, h: 2 * r }, ink);
			painter.circle({ x: -length / 2 + r, y: 0 }, r, ink);
			painter.circle({ x: length / 2 - r, y: 0 }, r, ink);
			const bands = resistorBands(Number(instance.params.resistance), Number(instance.params.tolerance));
			if (bands) {
				const band = (colour: BandColour, x: number) =>
					painter.rect({ x, y: -r, w: 0.14 * PITCH, h: 2 * r }, { color: BAND_INK[colour] });
				const start = -length / 2 + r + 0.05 * PITCH;
				bands.value.forEach((colour, i) => band(colour, start + i * 0.24 * PITCH));
				if (bands.tolerance) band(bands.tolerance, length / 2 - r - 0.1 * PITCH);
			}
			if (fault) painter.rect({ x: -length / 2, y: -r - 2, w: length, h: 2 * r + 4 }, undefined, { color: fault, width: 1.5 });
		});
	} else if (instance.kind === 'diode') {
		const { length, radius, body, band } = diodeSize(instance);
		drawLegs(painter, mid, [a, b]);
		reach = radius + 2;
		painter.transformed(mid, angle, () => {
			painter.rect({ x: -length / 2, y: -radius, w: length, h: 2 * radius }, { color: body });
			// The band, by the cathode.
			painter.rect({ x: length / 2 - 0.35 * PITCH, y: -radius, w: 0.2 * PITCH, h: 2 * radius }, { color: band });
			if (fault) painter.rect({ x: -length / 2, y: -radius - 2, w: length, h: 2 * radius + 4 }, undefined, { color: fault, width: 1.5 });
		});
	} else if (instance.kind === 'led') {
		drawLegs(painter, mid, [a, b]);
		reach = LED_RADIUS;
		painter.transformed(mid, angle, () => {
			const ink = ledInk(instance.params.colour);
			painter.circle({ x: 0, y: 0 }, LED_RADIUS, { color: ink, alpha: 0.85 }, { color: fault ?? '#00000066', width: fault ? 1.5 : 1 });
			// The flat side of the rim, by the cathode.
			const flat = LED_RADIUS * 0.8;
			const chord = Math.sqrt(LED_RADIUS ** 2 - flat ** 2);
			painter.line({ x: flat, y: -chord }, { x: flat, y: chord }, { color: '#00000088', width: px(painter, 1.5) });
		});
	} else {
		drawLegs(painter, mid, [a, b]);
		painter.circle(mid, DISC_RADIUS, { color: BOARD_COLOURS.capacitor }, { color: fault ?? '#9a6420', width: fault ? 1.5 : 1 });
	}

	const gap = reach + 0.45 * PITCH;
	drawName(painter, instance.name, { x: mid.x + normal.x * gap, y: mid.y + normal.y * gap });
}

/** A 9 V block on the table, its leads red from + and black from -. */
function drawBattery(
	painter: Painter,
	view: BreadboardView,
	instance: Instance,
	plus: Point,
	minus: Point,
	fault: string | null
): void {
	const at = view.table.batteries.get(instance.id);
	if (!at) return;
	const { w, h } = BATTERY_BODY;
	const terminals = batterySnaps(at);
	for (const [from, to, colour] of [
		[terminals.plus, plus, JUMPER_INK.red],
		[terminals.minus, minus, JUMPER_INK.black]
	] as const) {
		painter.line(from, to, { color: '#15181d', width: px(painter, 5) });
		painter.line(from, to, { color: colour, width: px(painter, 3.2) });
		painter.circle(to, 2.2, { color: BOARD_COLOURS.leg });
	}
	painter.rect(
		{ x: at.x - w / 2, y: at.y - h / 2, w, h },
		{ color: BOARD_COLOURS.battery },
		{ color: fault ?? '#555b66', width: fault ? 1.5 : 1 }
	);
	painter.rect({ x: at.x - w / 2, y: at.y - h / 2, w: w * 0.3, h }, { color: BOARD_COLOURS.band });
	for (const [terminal, sign] of [
		[terminals.plus, '+'],
		[terminals.minus, '−']
	] as const) {
		painter.rect({ x: terminal.x - 4, y: terminal.y - 5, w: 4, h: 10 }, { color: BOARD_COLOURS.leg });
		painter.text(sign, { x: terminal.x + 9, y: terminal.y }, {
			size: Math.min(9 * painter.viewport.scale, 13),
			color: '#e8eaee',
			baseline: 'middle',
			minSize: 6
		});
	}
	// In the middle of the dark part of the block.
	painter.text(formatWithUnit(Number(instance.params.voltage), 'V'), { x: at.x + 0.15 * w, y: at.y }, {
		size: Math.min(16 * painter.viewport.scale, 18),
		color: '#e8eaee',
		baseline: 'middle',
		minSize: 6,
		weight: '600'
	});
	drawName(painter, instance.name, { x: at.x, y: at.y + h / 2 + 0.6 * PITCH }, view.theme.labelStrong);
}

/** The box around some points, grown by `pad` on every side. */
function around(points: readonly Point[], pad: number): Rect {
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const x = Math.min(...xs) - pad;
	const y = Math.min(...ys) - pad;
	return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
}

const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** A tactile push button: a square body over its four legs, the cap in the middle. */
function drawButton(painter: Painter, instance: Instance, legs: readonly Point[], fault: string | null): void {
	const body = around(legs, BUTTON_PAD);
	painter.rect(body, { color: BOARD_COLOURS.button }, { color: fault ?? '#000000', width: fault ? 1.5 : 1 });
	for (const leg of legs) painter.rect({ x: leg.x - 3, y: leg.y - 3, w: 6, h: 6 }, { color: BOARD_COLOURS.leg });
	painter.circle(centre(body), buttonCap(body), { color: BOARD_COLOURS.cap }, { color: '#000000', width: 1 });
	drawName(painter, instance.name, { x: body.x + body.w / 2, y: body.y + body.h + 0.45 * PITCH });
}

/**
 * The largest push button body that can be pressed. Only legs spread across
 * the table make one larger, and a body that size is no button to aim at:
 * it would also have the scene index every cell of the table it covers.
 */
const MAX_BUTTON = 10 * PITCH;

/** Each push button's body that can be pressed, by id, in the order they are drawn. */
export function buttonBodies(table: Table, breadboard: Breadboard, schematic: Schematic): Array<{ id: string; body: Rect }> {
	const instances = new Map(schematic.instances.map((i) => [i.id, i] as const));
	const bodies: Array<{ id: string; body: Rect }> = [];
	for (const placement of breadboard.placements) {
		const instance = instances.get(placement.part);
		if (instance?.kind !== 'pushbutton') continue;
		const legs = legPoints(table, placement, instance);
		const body = legs && around(legs, BUTTON_PAD);
		if (body && body.w <= MAX_BUTTON && body.h <= MAX_BUTTON) bodies.push({ id: instance.id, body });
	}
	return bodies;
}

/** The push button whose body is under a point, by id, or null: the one drawn last where two overlap. */
export function buttonAt(table: Table, breadboard: Breadboard, schematic: Schematic, point: Point): string | null {
	const found = buttonBodies(table, breadboard, schematic).findLast(
		({ body }) => point.x >= body.x && point.x <= body.x + body.w && point.y >= body.y && point.y <= body.y + body.h
	);
	return found?.id ?? null;
}

/** The radius of a push button's cap, for a body of this size. */
function buttonCap(body: Rect): number {
	return Math.min(body.w, body.h) * 0.3;
}

/** The radius of a trimmer's round body. */
const POT_RADIUS = 1.3 * PITCH;

/** A TO-92 case, 4.8 mm across: its radius, and how far its flat is from the middle. */
const TO92 = { radius: 0.95 * PITCH, flat: 0.5 * PITCH };

const boxBody = (bounds: Rect): Body => ({
	bounds,
	hit: (p, tolerance) =>
		p.x >= bounds.x - tolerance &&
		p.x <= bounds.x + bounds.w + tolerance &&
		p.y >= bounds.y - tolerance &&
		p.y <= bounds.y + bounds.h + tolerance
});

/** A round body at `at`, and the legs from it, which are as good a handle. */
const roundBody = (at: Point, radius: number, legs: readonly Point[]): Body => ({
	bounds: around([at, ...legs], radius),
	hit: (p, tolerance) =>
		Math.hypot(p.x - at.x, p.y - at.y) <= radius + tolerance ||
		legs.some((leg) => segmentDistance(p, at, leg) <= tolerance)
});

/**
 * A part's body where it is drawn, for the hit test and the selection: the
 * board of a part that holds sockets, or the body over a placed part's legs.
 * Null for a part that is neither.
 */
export function partBody(table: Table, placement: Placement | undefined, instance: Instance): Body | null {
	const holder = table.holders.get(instance.id);
	const shape = holderShape(instance.kind)?.body;
	if (holder && shape) return boxBody({ ...shape, x: holder.x + shape.x, y: holder.y + shape.y });
	const legs = placement && legPoints(table, placement, instance);
	if (!legs) return null;
	switch (instance.kind) {
		case 'resistor': {
			const [a, b] = legs;
			const span = Math.hypot(b.x - a.x, b.y - a.y);
			if (span < RESISTOR.length + 0.2 * PITCH) return roundBody(a, RESISTOR.width / 2, [b]);
			const r = RESISTOR.width / 2;
			return {
				bounds: around([a, b], r),
				hit: (p, tolerance) => segmentDistance(p, a, b) <= r + tolerance
			};
		}
		case 'diode': {
			const [a, b] = legs;
			const { radius } = diodeSize(instance);
			return { bounds: around([a, b], radius), hit: (p, tolerance) => segmentDistance(p, a, b) <= radius + tolerance };
		}
		case 'led':
			return roundBody(middle(legs[0], legs[1]), LED_RADIUS, legs);
		case 'capacitor':
			return roundBody(middle(legs[0], legs[1]), DISC_RADIUS, legs);
		case 'battery': {
			const at = table.batteries.get(instance.id);
			if (!at) return null;
			const { w, h } = BATTERY_BODY;
			return boxBody({ x: at.x - w / 2, y: at.y - h / 2, w, h });
		}
		case 'pushbutton':
			return boxBody(around(legs, BUTTON_PAD));
		case 'potentiometer':
			return roundBody(centre(around(legs, 0)), POT_RADIUS, []);
		case 'temperature':
		case 'npn':
		case 'pnp':
		case 'nmos':
			return roundBody(centre(around(legs, 0)), TO92.radius, legs);
	}
	return null;
}

/** A trimmer: a round body over its three legs, the knob turned to where the wiper is. */
function drawPot(painter: Painter, instance: Instance, legs: readonly Point[], fault: string | null): void {
	const box = around(legs, 0);
	const at = centre(box);
	const radius = POT_RADIUS;
	drawLegs(painter, at, legs);
	painter.circle(at, radius, { color: BOARD_COLOURS.trimmer }, { color: fault ?? '#1d3c6c', width: fault ? 1.5 : 1 });
	painter.circle(at, radius * 0.55, { color: BOARD_COLOURS.knob });
	// A quarter of a turn either side of straight up is the end of the track.
	const axis = Math.atan2(legs[legs.length - 1].y - legs[0].y, legs[legs.length - 1].x - legs[0].x);
	const position = Math.min(Math.max(Number(instance.params.position ?? 0.5), 0), 1);
	const turn = axis - Math.PI / 2 + (position - 0.5) * 1.5 * Math.PI;
	const slot = radius * 0.5;
	painter.line(
		{ x: at.x - Math.cos(turn) * slot * 0.4, y: at.y - Math.sin(turn) * slot * 0.4 },
		{ x: at.x + Math.cos(turn) * slot, y: at.y + Math.sin(turn) * slot },
		{ color: '#1b1d21', width: px(painter, 2.5) }
	);
	drawName(painter, instance.name, { x: at.x, y: at.y + radius + 0.45 * PITCH });
}

/** A TO-92 case from above: round behind, cut flat in front, over three legs in a row. */
function drawTo92(painter: Painter, instance: Instance, print: string, legs: readonly Point[], fault: string | null): void {
	const [first, last] = [legs[0], legs[legs.length - 1]];
	const at = middle(first, last);
	const { radius, flat } = TO92;
	for (const leg of legs) painter.circle(leg, 1.8, { color: BOARD_COLOURS.leg });
	const angle = (Math.atan2(last.y - first.y, last.x - first.x) * 180) / Math.PI;
	painter.transformed(at, angle, () => {
		const half = Math.sqrt(radius * radius - flat * flat);
		const body = new Path2D(`M${half} ${flat} A${radius} ${radius} 0 1 0 ${-half} ${flat} Z`);
		painter.fillPath(body, { color: BOARD_COLOURS.chip });
		painter.strokePath(body, { color: fault ?? '#0f1013', width: fault ? 1.5 : 1 });
	});
	painter.text(print, at, {
		size: Math.min(6 * painter.viewport.scale, 9),
		color: BOARD_COLOURS.silk,
		baseline: 'middle',
		minSize: 5
	});
	drawName(painter, instance.name, { x: at.x, y: at.y + radius + 0.45 * PITCH });
}

/**
 * The run on the board: each hole tinted with its net's voltage, the LEDs lit
 * by their current or burnt, the Uno's own LEDs, and a button held down.
 */
export function drawLive(painter: Painter, view: BreadboardView, live: LiveBoard): void {
	if (live.showVoltage) {
		const half = HOLE_SIZE / 2;
		for (const board of view.breadboard.boards) {
			for (const name of HOLES) {
				const net = view.holeNet.get(holeKey(board.id, name));
				// A marked net keeps its mark: it is what someone is looking at.
				if (net === undefined || live.floating.has(net) || marked(view, net, stripKey(board.id, STRIP_OF.get(name)!))) continue;
				const volts = live.netVoltage.get(net);
				if (volts === undefined) continue;
				const offset = holeOffset(name)!;
				painter.rect(
					{ x: board.x + offset.x - half, y: board.y + offset.y - half, w: HOLE_SIZE, h: HOLE_SIZE },
					{ color: voltageColour(volts, live.voltageRange) }
				);
			}
		}
	}

	const instances = new Map(view.schematic.instances.map((i) => [i.id, i] as const));
	for (const placement of view.breadboard.placements) {
		const instance = instances.get(placement.part);
		if (!instance || (instance.kind !== 'led' && instance.kind !== 'pushbutton')) continue;
		const legs = legPoints(view.table, placement, instance);
		if (!legs) continue;
		if (instance.kind === 'pushbutton') {
			if (!live.pressed.has(instance.id)) continue;
			const body = around(legs, BUTTON_PAD);
			painter.circle(centre(body), buttonCap(body) * 0.8, { color: view.theme.accent }, { color: '#000000', width: 1 });
			continue;
		}
		const at = middle(legs[0], legs[1]);
		const burn = live.burnouts.get(instance.id);
		if (burn && live.time >= burn.time) {
			// The failure is a fact about the circuit, not a lighting effect: drawn whatever the light toggle says.
			painter.circle(at, LED_RADIUS, { color: CHAR }, { color: CRACK, width: 1 });
			painter.polyline(
				[
					{ x: at.x - 6, y: at.y - 5 },
					{ x: at.x - 1, y: at.y + 1 },
					{ x: at.x - 3, y: at.y + 4 },
					{ x: at.x + 3, y: at.y + 7 }
				],
				{ color: CRACK, width: 1.4 }
			);
			continue;
		}
		if (!live.showLight) continue;
		const lit = lightLevel(live.instanceCurrent.get(instance.id) ?? 0);
		if (lit > 0) drawLight(painter, at, ledColour(instance.params.colour).rgb, lit);
	}

	if (!live.showLight) return;
	for (const [id, at] of view.table.holders) {
		const instance = instances.get(id);
		const lights = instance && chipOf(instance.kind)?.board?.lights;
		if (instance && lights) drawBoardLights(painter, live.segmentCurrent, { ...instance, ...at, rotation: 0 }, lights);
	}
}
