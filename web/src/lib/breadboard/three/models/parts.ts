/**
 * The parts that plug into a board, as pieces made from where their legs
 * are: a leg is in its hole by construction.
 *
 * Sizes are the real parts' sizes, in millimetres. Colours and values come
 * from where the flat view takes them: the bands from `resistorBands`, an
 * LED's colour from `ledInk`.
 */

import type { Vec2 } from '../../../canvas/geometry';
import { ledInk } from '../../../schematic/led';
import type { Instance, Point } from '../../../schematic/model';
import { BAND_INK, resistorBands } from '../../bands';
import { BOARD_COLOURS, JUMPER_INK } from '../../colours';
import { BATTERY_BODY, batterySnaps } from '../../table';
import { ROUND_SIDES, rod, shadow, slab, turnTo, type Piece, type Quat } from '../pieces';
import { MM, type Vec3 } from '../space';
import { SHADOW_MARGIN } from './board';
import { leadPath, plugPieces, wireTube } from './jumper';

/** A leg's end in the scene: on its hole, or on the surface under an end in the air. */
export interface LegPoint {
	name: string;
	at: Vec3;
	/** Whether the end is in a hole or a socket. */
	plugged: boolean;
}

/** What a model needs besides its legs. */
export interface PartSite {
	/** Where a battery's block lies. */
	body?: Point;
	/** How high the surface is under a table point: what a battery's lead lies on. */
	ground?: (x: number, z: number) => number;
}

/** A part's leg, 0.6 mm wire. */
const LEG_RADIUS = 0.3 * MM;

/** A resistor's body: 6.3 mm long and 2.4 mm thick, of which each rounded end is this long. */
export const RESISTOR = { length: 6.3 * MM, radius: 1.2 * MM, end: 0.7 * MM };
/** A band: how wide, where the first is from the end, and from one to the next. */
const BAND = { width: 0.5 * MM, first: 1.25 * MM, step: 0.85 * MM, proud: 0.04 * MM };

/** A 5 mm LED: its lens, the flange under it, and how far it stands clear of the board. */
export const LED = {
	radius: 2.5 * MM,
	body: 5.1 * MM,
	flange: { radius: 2.9 * MM, height: 1 * MM, flat: 2.4 * MM },
	clear: 4 * MM,
	/** Its legs, a tenth of an inch apart where they leave it. */
	legs: 1.27 * MM,
	/** How much shorter the cathode's leg is than the anode's. */
	shorter: 2 * MM
};

/** A ceramic disc, 5 mm across and 2 mm thick. */
const DISC = { radius: 2.5 * MM, squash: 0.4, clear: 2 * MM };

/** A tactile push button: a 6 mm square body 3.5 mm high, a plate on it, a cap that travels. */
export const BUTTON = { side: 6 * MM, height: 3.5 * MM, clear: 0.3 * MM, plate: 0.3 * MM, cap: { radius: 1.75 * MM, height: 1.5 * MM } };

/** A trimmer: a 9.5 mm square body 5 mm high, a shaft with a slot. */
export const TRIMMER = { side: 9.5 * MM, height: 5 * MM, clear: 1 * MM, shaft: { radius: 3 * MM, height: 1.6 * MM }, slot: { length: 5 * MM, width: 0.8 * MM, height: 0.3 * MM } };

/** A 9 V block lying on the table is 17.5 mm high. */
export const BATTERY_HEIGHT = 17.5 * MM;
/** Its snaps: the round one is plus, the wide one minus. */
const SNAP = { length: 2.6 * MM, plus: 2.9 * MM, minus: 4 * MM };

const leg = (from: Vec3, to: Vec3) => rod(from, to, LEG_RADIUS, 'metal', BOARD_COLOURS.leg);

const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

/** The way from one point to another over the table, as a unit step; along x for two at one place. */
function along(a: Vec3, b: Vec3): { x: number; z: number; span: number } {
	const span = Math.hypot(b[0] - a[0], b[2] - a[2]);
	return span > 1e-9 ? { x: (b[0] - a[0]) / span, z: (b[2] - a[2]) / span, span } : { x: 1, z: 0, span: 0 };
}

/** A turn about the vertical that takes the x axis to a direction over the table. */
function facing(x: number, z: number): Quat {
	const angle = Math.atan2(-z, x);
	return [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
}

/** A leg from its end straight up to a knee, then on to where it goes into the body. */
function bentLeg(end: Vec3, knee: number, body: Vec3): Piece[] {
	const height = Math.max(knee, end[1] + LEG_RADIUS);
	const corner: Vec3 = [end[0], height, end[2]];
	const pieces = [leg(end, corner)];
	if (Math.hypot(body[0] - corner[0], body[1] - corner[1], body[2] - corner[2]) > 1e-6) pieces.push(leg(corner, body));
	return pieces;
}

/** A resistor's body about a point, along a unit direction: a cylinder, a rounded end each way, and its bands from the first end. */
function resistorBody(instance: Instance, centre: Vec3, direction: Vec3): Piece[] {
	const { length, radius, end } = RESISTOR;
	const turn = turnTo(direction);
	const at = (offset: number): Vec3 => [
		centre[0] + direction[0] * offset,
		centre[1] + direction[1] * offset,
		centre[2] + direction[2] * offset
	];
	const pieces: Piece[] = [
		{
			shape: 'cylinder',
			geometry: { radius, height: length - 2 * end, sides: ROUND_SIDES },
			at: { position: centre, quaternion: turn },
			material: 'plastic',
			colour: BOARD_COLOURS.resistor
		}
	];
	for (const side of [-1, 1]) {
		pieces.push({
			shape: 'sphere',
			geometry: { radius, dome: true, coarse: true, squash: [1, end / radius, 1] },
			at: {
				position: at(side * (length / 2 - end)),
				quaternion: side > 0 ? turn : turnTo([-direction[0], -direction[1], -direction[2]])
			},
			material: 'plastic',
			colour: BOARD_COLOURS.resistor
		});
	}
	const bands = resistorBands(Number(instance.params.resistance), Number(instance.params.tolerance));
	if (!bands) return pieces;
	const band = (colour: string, offset: number): Piece => ({
		shape: 'cylinder',
		geometry: { radius: radius + BAND.proud, height: BAND.width, sides: ROUND_SIDES, open: true },
		at: { position: at(offset), quaternion: turn },
		material: 'plastic',
		colour
	});
	bands.value.forEach((colour, i) => pieces.push(band(BAND_INK[colour], -length / 2 + BAND.first + i * BAND.step)));
	// The tolerance is set apart, by the other end.
	if (bands.tolerance) pieces.push(band(BAND_INK[bands.tolerance], length / 2 - BAND.first));
	return pieces;
}

function resistor(instance: Instance, legs: readonly LegPoint[]): Piece[] {
	const [a, b] = [legs[0].at, legs[1].at];
	const { length, radius } = RESISTOR;
	const way = along(a, b);
	const top = Math.max(a[1], b[1]);
	// Too close for it to lie between them, it stands on its first leg, the other bent over to it.
	if (way.span < length + 2 * MM) {
		const foot = top + 1 * MM;
		const head = foot + length;
		const over = head + 1.5 * MM;
		return [
			leg(a, [a[0], foot, a[2]]),
			...resistorBody(instance, [a[0], foot + length / 2, a[2]], [0, 1, 0]),
			leg([a[0], head, a[2]], [a[0], over, a[2]]),
			leg([b[0], over, b[2]], [a[0], over, a[2]]),
			leg(b, [b[0], over, b[2]])
		];
	}
	const height = top + radius + 0.5 * MM;
	const centre: Vec3 = [(a[0] + b[0]) / 2, height, (a[2] + b[2]) / 2];
	const direction: Vec3 = [way.x, 0, way.z];
	const end = (side: number): Vec3 => [centre[0] + side * way.x * (length / 2), height, centre[2] + side * way.z * (length / 2)];
	return [...bentLeg(a, height, end(-1)), ...bentLeg(b, height, end(1)), ...resistorBody(instance, centre, direction)];
}

/**
 * A circle with one side cut flat, as an LED's flange is by its cathode:
 * `flat` from the centre along a direction. The flat is one straight edge,
 * with no point along it.
 */
export function flangeOutline(radius: number, flat: number, toward: { x: number; z: number }): Vec2[] {
	const ring = Array.from({ length: ROUND_SIDES }, (_, i) => {
		const angle = (i / ROUND_SIDES) * 2 * Math.PI;
		const x = radius * Math.cos(angle);
		const y = radius * Math.sin(angle);
		const past = x * toward.x + y * toward.z - flat;
		return past > 0 ? { x: x - past * toward.x, y: y - past * toward.z, cut: true } : { x, y, cut: false };
	});
	// Of the points moved onto the flat, only its two ends are corners.
	const kept = ring.filter((point, i) => {
		if (!point.cut) return true;
		const before = ring[(i + ring.length - 1) % ring.length];
		const after = ring[(i + 1) % ring.length];
		return !before.cut || !after.cut;
	});
	return kept.map(({ x, y }) => ({ x, y }));
}

function led(instance: Instance, legs: readonly LegPoint[]): Piece[] {
	const [anode, cathode] = legs;
	const way = along(anode.at, cathode.at);
	const plugged = legs.filter((l) => l.plugged);
	const stands = Math.max(...(plugged.length > 0 ? plugged : legs).map((l) => l.at[1]));
	const base = stands + LED.clear;
	const centre = mid(anode.at, cathode.at);
	const colour = ledInk(instance.params.colour);
	const under = (side: number): Vec3 => [centre[0] + side * way.x * LED.legs, base, centre[2] + side * way.z * LED.legs];
	// In the air the cathode's leg is seen to be the shorter one: it stops short of the surface.
	const short: Vec3 = cathode.plugged
		? cathode.at
		: [cathode.at[0], Math.min(cathode.at[1] + LED.shorter, base - LED.shorter), cathode.at[2]];
	const knee = stands + 1.5 * MM;
	const { flange } = LED;
	return [
		...bentLeg(anode.at, knee, under(-1)),
		...bentLeg(short, knee, under(1)),
		{
			shape: 'extrude',
			geometry: { outline: flangeOutline(flange.radius, flange.flat, way), depth: flange.height },
			at: { position: [centre[0], base, centre[2]] },
			material: 'lens',
			colour,
			role: 'lens'
		},
		{
			shape: 'cylinder',
			geometry: { radius: LED.radius, height: LED.body, sides: ROUND_SIDES },
			at: { position: [centre[0], base + flange.height + LED.body / 2, centre[2]] },
			material: 'lens',
			colour,
			role: 'lens'
		},
		{
			shape: 'sphere',
			geometry: { radius: LED.radius, dome: true },
			at: { position: [centre[0], base + flange.height + LED.body, centre[2]] },
			material: 'lens',
			colour,
			role: 'lens'
		}
	];
}

function capacitor(legs: readonly LegPoint[]): Piece[] {
	const [a, b] = [legs[0].at, legs[1].at];
	const way = along(a, b);
	const top = Math.max(a[1], b[1]);
	const centre = mid(a, b);
	const height = top + DISC.clear + DISC.radius;
	// Each leg goes into the disc's lower edge, no further apart than the disc is wide.
	const reach = Math.min(way.span / 2, DISC.radius * 0.6);
	const into = (side: number): Vec3 => [centre[0] + side * way.x * reach, height - DISC.radius * 0.7, centre[2] + side * way.z * reach];
	return [
		...bentLeg(a, top + 1 * MM, into(-1)),
		...bentLeg(b, top + 1 * MM, into(1)),
		{
			shape: 'sphere',
			// A disc: thin across the line of its legs.
			geometry: { radius: DISC.radius, squash: [1, 1, DISC.squash] },
			at: { position: [centre[0], height, centre[2]], quaternion: facing(way.x, way.z) },
			material: 'plastic',
			colour: BOARD_COLOURS.capacitor
		}
	];
}

/** The middle of some scene points over the table, at the height of the highest. */
function middleOf(points: readonly Vec3[]): Vec3 {
	const n = points.length;
	return [
		points.reduce((sum, p) => sum + p[0], 0) / n,
		Math.max(...points.map((p) => p[1])),
		points.reduce((sum, p) => sum + p[2], 0) / n
	];
}

/** A leg of a body that sits flat: up from its hole, then in to the nearest point of the body's side. */
function tuckedLeg(end: Vec3, centre: Vec3, half: number, height: number): Piece[] {
	const clamp = (value: number, about: number) => Math.min(Math.max(value, about - half), about + half);
	return bentLeg(end, height, [clamp(end[0], centre[0]), height, clamp(end[2], centre[2])]);
}

function pushbutton(legs: readonly LegPoint[]): Piece[] {
	const ends = legs.map((l) => l.at);
	const centre = middleOf(ends);
	const { side, height, clear, plate, cap } = BUTTON;
	const bottom = centre[1] + clear;
	const top = bottom + height;
	return [
		...ends.flatMap((end) => tuckedLeg(end, centre, side / 2, bottom + 1 * MM)),
		slab(centre[0] - side / 2, centre[2] - side / 2, side, side, bottom, top, BOARD_COLOURS.button),
		{
			shape: 'box',
			geometry: { size: [side * 0.94, plate, side * 0.94] },
			at: { position: [centre[0], top + plate / 2, centre[2]] },
			material: 'metal',
			colour: BOARD_COLOURS.shell
		},
		{
			shape: 'cylinder',
			geometry: { radius: cap.radius, height: cap.height, sides: ROUND_SIDES },
			at: { position: [centre[0], top + plate + cap.height / 2, centre[2]] },
			material: 'plastic',
			colour: BOARD_COLOURS.cap,
			role: 'cap'
		}
	];
}

/**
 * How far a trimmer's slot is turned over the table, for where its wiper
 * is: across its legs at the middle, a turn of 270° from one end of the
 * track to the other, as the flat view draws it.
 */
export function shaftAngle(position: number, axis: number): number {
	const at = Math.min(Math.max(Number.isFinite(position) ? position : 0.5, 0), 1);
	return axis - Math.PI / 2 + (at - 0.5) * 1.5 * Math.PI;
}

function potentiometer(instance: Instance, legs: readonly LegPoint[]): Piece[] {
	const ends = legs.map((l) => l.at);
	const centre = middleOf(ends);
	const { side, height, clear, shaft, slot } = TRIMMER;
	const bottom = centre[1] + clear;
	const top = bottom + height;
	const first = ends[0];
	const last = ends[ends.length - 1];
	const angle = shaftAngle(Number(instance.params.position ?? 0.5), Math.atan2(last[2] - first[2], last[0] - first[0]));
	return [
		...ends.flatMap((end) => tuckedLeg(end, centre, side / 2, bottom + 1 * MM)),
		slab(centre[0] - side / 2, centre[2] - side / 2, side, side, bottom, top, BOARD_COLOURS.trimmer),
		{
			shape: 'cylinder',
			geometry: { radius: shaft.radius, height: shaft.height, sides: ROUND_SIDES },
			at: { position: [centre[0], top + shaft.height / 2, centre[2]] },
			material: 'plastic',
			colour: BOARD_COLOURS.knob,
			role: 'shaft'
		},
		{
			shape: 'box',
			geometry: { size: [slot.length, slot.height, slot.width] },
			at: {
				position: [centre[0], top + shaft.height + slot.height / 2, centre[2]],
				quaternion: facing(Math.cos(angle), Math.sin(angle))
			},
			material: 'plastic',
			colour: BOARD_COLOURS.sleeve,
			role: 'shaft'
		}
	];
}

function battery(legs: readonly LegPoint[], site: PartSite): Piece[] {
	const { body } = site;
	if (!body) return [];
	const ground = site.ground ?? (() => 0);
	const { w, h } = BATTERY_BODY;
	const left = body.x - w / 2;
	const near = body.y - h / 2;
	const band = w * 0.3;
	const pieces: Piece[] = [
		shadow(left, near, w, h, SHADOW_MARGIN),
		slab(left, near, band, h, 0, BATTERY_HEIGHT, BOARD_COLOURS.band),
		slab(left + band, near, w - band, h, 0, BATTERY_HEIGHT, BOARD_COLOURS.battery)
	];
	const snaps = batterySnaps(body);
	const leads = [
		[legs[0], snaps.plus, SNAP.plus, JUMPER_INK.red],
		[legs[1], snaps.minus, SNAP.minus, JUMPER_INK.black]
	] as const;
	for (const [end, snap, radius, colour] of leads) {
		const tip: Vec3 = [snap.x - SNAP.length, BATTERY_HEIGHT / 2, snap.y];
		pieces.push({
			shape: 'cylinder',
			geometry: { radius, height: SNAP.length, sides: ROUND_SIDES },
			at: { position: [snap.x - SNAP.length / 2, BATTERY_HEIGHT / 2, snap.y], quaternion: turnTo([-1, 0, 0]) },
			material: 'metal',
			colour: BOARD_COLOURS.shell
		});
		pieces.push(wireTube(leadPath(tip, [-4 * MM, 0, 0], end.at, ground), colour));
		pieces.push(...plugPieces(end.at));
	}
	return pieces;
}

/**
 * A placed part as pieces, from its legs in its footprint's order. Empty for
 * a kind with no model.
 */
export function partPieces(instance: Instance, legs: readonly LegPoint[], site: PartSite = {}): Piece[] {
	switch (instance.kind) {
		case 'resistor':
			return resistor(instance, legs);
		case 'led':
			return led(instance, legs);
		case 'capacitor':
			return capacitor(legs);
		case 'pushbutton':
			return pushbutton(legs);
		case 'potentiometer':
			return potentiometer(instance, legs);
		case 'battery':
			return battery(legs, site);
	}
	return [];
}
