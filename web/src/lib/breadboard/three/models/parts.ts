/**
 * The parts that plug into a board, as pieces made from where their legs
 * are: a leg is in its hole by construction.
 *
 * Each is at its simplest true shape for now: a body in the part's colour
 * over legs in the right holes.
 */

import { ledInk } from '../../../schematic/led';
import type { Instance, Point } from '../../../schematic/model';
import { PITCH } from '../../board';
import { BOARD_COLOURS, JUMPER_INK } from '../../colours';
import { BATTERY_BODY } from '../../table';
import { ROUND_SIDES, slab, turnTo, wire, type Piece } from '../pieces';
import { MM, type Vec3 } from '../space';
import { JUMPER_RADIUS, wirePath } from './jumper';

/** A leg's end in the scene: on its hole, or on the surface under an end in the air. */
export interface LegPoint {
	name: string;
	at: Vec3;
	/** Whether the end is in a hole or a socket. */
	plugged: boolean;
}

/** A part's leg, 0.6 mm wire. */
const LEG_RADIUS = 0.3 * MM;

/** A battery's block, lying on the table: 17.5 mm high. */
export const BATTERY_HEIGHT = 17.5 * MM;

const leg = (from: Vec3, to: Vec3) => wire(from, to, LEG_RADIUS, 'metal', BOARD_COLOURS.leg);

const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

/** A leg from its hole straight up to a height, then across to the body. */
function bentLeg(end: Vec3, height: number, body: Vec3): Piece[] {
	const knee: Vec3 = [end[0], height, end[2]];
	const pieces = [leg(end, knee)];
	if (Math.hypot(body[0] - knee[0], body[2] - knee[2]) > 1e-6) pieces.push(leg(knee, [body[0], height, body[2]]));
	return pieces;
}

function resistor(legs: readonly LegPoint[]): Piece[] {
	const [a, b] = [legs[0].at, legs[1].at];
	const radius = 1.2 * MM;
	const height = Math.max(a[1], b[1]) + radius + 1 * MM;
	const centre: Vec3 = [(a[0] + b[0]) / 2, height, (a[2] + b[2]) / 2];
	const span = Math.hypot(b[0] - a[0], b[2] - a[2]);
	const length = Math.min(6.3 * MM, Math.max(span - 2 * MM, 2 * MM));
	return [
		...bentLeg(a, height, centre),
		...bentLeg(b, height, centre),
		{
			shape: 'cylinder',
			geometry: { radius, height: length, sides: ROUND_SIDES },
			at: { position: centre, quaternion: turnTo(span > 0 ? [b[0] - a[0], 0, b[2] - a[2]] : [1, 0, 0]) },
			material: 'plastic',
			colour: BOARD_COLOURS.resistor
		}
	];
}

function led(instance: Instance, legs: readonly LegPoint[]): Piece[] {
	const [a, b] = [legs[0].at, legs[1].at];
	const radius = 2.5 * MM;
	const base = Math.max(a[1], b[1]) + 4 * MM;
	const body = 6 * MM;
	const centre = mid(a, b);
	const colour = ledInk(instance.params.colour);
	return [
		...bentLeg(a, base, centre),
		...bentLeg(b, base, centre),
		{
			shape: 'cylinder',
			geometry: { radius, height: body, sides: ROUND_SIDES },
			at: { position: [centre[0], base + body / 2, centre[2]] },
			material: 'lens',
			colour,
			role: 'lens'
		},
		{
			shape: 'sphere',
			geometry: { radius, dome: true },
			at: { position: [centre[0], base + body, centre[2]] },
			material: 'lens',
			colour,
			role: 'lens'
		}
	];
}

function capacitor(legs: readonly LegPoint[]): Piece[] {
	const [a, b] = [legs[0].at, legs[1].at];
	const radius = 2.5 * MM;
	const height = Math.max(a[1], b[1]) + 2 * MM + radius;
	const centre = mid(a, b);
	const span = Math.hypot(b[0] - a[0], b[2] - a[2]);
	return [
		...bentLeg(a, height - radius, centre),
		...bentLeg(b, height - radius, centre),
		{
			shape: 'sphere',
			// A disc: thin across the line of its legs.
			geometry: { radius, squash: [1, 1, 0.4] },
			at: {
				position: [centre[0], height, centre[2]],
				quaternion: span > 0 ? aboutUp(Math.atan2(-(b[2] - a[2]), b[0] - a[0])) : undefined
			},
			material: 'plastic',
			colour: BOARD_COLOURS.capacitor
		}
	];
}

/** A turn about the vertical, anticlockwise seen from above. */
function aboutUp(angle: number): readonly [number, number, number, number] {
	return [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
}

/** The box around some scene points on the table, grown by a pad. */
function around(points: readonly Vec3[], pad: number): { x: number; z: number; w: number; d: number } {
	const xs = points.map((p) => p[0]);
	const zs = points.map((p) => p[2]);
	const x = Math.min(...xs) - pad;
	const z = Math.min(...zs) - pad;
	return { x, z, w: Math.max(...xs) + pad - x, d: Math.max(...zs) + pad - z };
}

function pushbutton(legs: readonly LegPoint[]): Piece[] {
	const ends = legs.map((l) => l.at);
	const surface = Math.max(...ends.map((p) => p[1]));
	const box = around(ends, 0.3 * PITCH);
	const top = surface + 3.5 * MM;
	return [
		...ends.map((end) => leg(end, [end[0], surface + 1 * MM, end[2]])),
		slab(box.x, box.z, box.w, box.d, surface + 0.5 * MM, top, BOARD_COLOURS.button),
		{
			shape: 'cylinder',
			geometry: { radius: Math.min(box.w, box.d) * 0.3, height: 1.5 * MM, sides: ROUND_SIDES },
			at: { position: [box.x + box.w / 2, top + 0.75 * MM, box.z + box.d / 2] },
			material: 'plastic',
			colour: BOARD_COLOURS.cap,
			role: 'cap'
		}
	];
}

function potentiometer(legs: readonly LegPoint[]): Piece[] {
	const ends = legs.map((l) => l.at);
	const surface = Math.max(...ends.map((p) => p[1]));
	const box = around(ends, 0);
	const centre: Vec3 = [box.x + box.w / 2, surface, box.z + box.d / 2];
	const side = 9.5 * MM;
	const top = surface + 1 * MM + 5 * MM;
	return [
		...ends.map((end) => leg(end, [end[0], surface + 1 * MM, end[2]])),
		slab(centre[0] - side / 2, centre[2] - side / 2, side, side, surface + 1 * MM, top, BOARD_COLOURS.trimmer),
		{
			shape: 'cylinder',
			geometry: { radius: side * 0.3, height: 2 * MM, sides: ROUND_SIDES },
			at: { position: [centre[0], top + 1 * MM, centre[2]] },
			material: 'plastic',
			colour: BOARD_COLOURS.knob,
			role: 'shaft'
		}
	];
}

function battery(legs: readonly LegPoint[], body: Point): Piece[] {
	const { w, h } = BATTERY_BODY;
	const pieces: Piece[] = [slab(body.x - w / 2, body.y - h / 2, w, h, 0, BATTERY_HEIGHT, BOARD_COLOURS.battery)];
	const leads = [
		[legs[0], -PITCH, JUMPER_INK.red],
		[legs[1], PITCH, JUMPER_INK.black]
	] as const;
	for (const [end, across, colour] of leads) {
		// From its snap on the end of the block that faces the board.
		const from: Vec3 = [body.x + across, BATTERY_HEIGHT / 2, body.y - h / 2];
		pieces.push({
			shape: 'tube',
			geometry: { path: wirePath(from, end.at), radius: JUMPER_RADIUS, sides: 6 },
			at: { position: [0, 0, 0] },
			material: 'plastic',
			colour
		});
	}
	return pieces;
}

/**
 * A placed part as pieces, from its legs in its footprint's order. `body` is
 * where a battery's block lies. Empty for a kind with no model.
 */
export function partPieces(instance: Instance, legs: readonly LegPoint[], body?: Point): Piece[] {
	switch (instance.kind) {
		case 'resistor':
			return resistor(legs);
		case 'led':
			return led(instance, legs);
		case 'capacitor':
			return capacitor(legs);
		case 'pushbutton':
			return pushbutton(legs);
		case 'potentiometer':
			return potentiometer(legs);
		case 'battery':
			return body ? battery(legs, body) : [];
	}
	return [];
}
