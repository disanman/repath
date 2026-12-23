/**
 * The parts that plug into a board, as pieces made from where their legs
 * are: a leg is in its hole by construction.
 *
 * Sizes are the real parts' sizes, in millimetres. Colours and values come
 * from where the flat view takes them: the bands from `resistorBands`, an
 * LED's colour from `lensInk`.
 */

import type { Vec2 } from '../../../canvas/geometry';
import type { Instance, Point } from '../../../schematic/model';
import { BAND_INK, resistorBands } from '../../bands';
import { BOARD_COLOURS, JUMPER_INK, lensInk } from '../../colours';
import { diodeCase } from '../../diode';
import { BATTERY_BODY, batterySnaps } from '../../table';
import { rounded } from '../curve';
import { INKS } from '../inks';
import { capacitorCode, digitLabel, label, voltageGlyphs } from '../labels';
import { SKIN, shadow, slab, turnTo, upright, type Piece, type Quat } from '../pieces';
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

/** A part's leg, 0.6 mm wire, and how round its bends are. */
const LEG = { radius: 0.3 * MM, sides: 7, bend: 0.8 * MM };

/** A resistor's body: 6.3 mm long and 2.4 mm thick at its ends, where the caps are under the lacquer, and a little less between them. */
export const RESISTOR = { length: 6.3 * MM, radius: 1.2 * MM, waist: 0.98 * MM };
/** Half of it, as distances from its middle and how thick it is there: rounded off at the tip. */
const RESISTOR_HALF: ReadonlyArray<readonly [number, number]> = [
	[1.3 * MM, RESISTOR.waist],
	[1.75 * MM, 1.14 * MM],
	[2.35 * MM, RESISTOR.radius],
	[2.77 * MM, 1.08 * MM],
	[3.07 * MM, 0.7 * MM],
	[RESISTOR.length / 2, 0]
];
const RESISTOR_SIDES = 16;
/** A band: how wide, where the first is from the end, and from one to the next. */
const BAND = { width: 0.5 * MM, first: 1.25 * MM, step: 0.85 * MM, proud: 0.05 * MM };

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
/** As many round the lens as round the dome on it. */
const LENS_SIDES = 24;
const FLANGE_SIDES = 40;

/** A ceramic disc, 5 mm across and 2 mm thick. */
const DISC = { radius: 2.5 * MM, thick: 2 * MM, clear: 2 * MM, sides: 24 };
/** One digit of its code. */
const DIGIT = { width: 0.86 * MM, height: 1.29 * MM };

/** A tactile push button: a 6 mm square body 3.5 mm high, a plate on it, a cap that travels. */
export const BUTTON = { side: 6 * MM, height: 3.5 * MM, clear: 0.3 * MM, plate: 0.3 * MM, cap: { radius: 1.75 * MM, height: 1.5 * MM } };

/** A trimmer: a 9.5 mm square body 5 mm high, a shaft with a slot. */
export const TRIMMER = { side: 9.5 * MM, height: 5 * MM, clear: 1 * MM, shaft: { radius: 3 * MM, height: 1.6 * MM }, slot: { length: 4.4 * MM, width: 0.8 * MM, height: 0.3 * MM } };

/** A TO-92 case: 4.8 mm across, its front cut flat, standing on its three legs. */
const TO92 = { radius: 2.4 * MM, flat: 1.25 * MM, height: 4.6 * MM, clear: 3 * MM, legs: 1.27 * MM };

/** A 9 V block lying on the table is 17.5 mm high. */
export const BATTERY_HEIGHT = 17.5 * MM;
/** How round a battery's edges are, and how far its rolled rims stand off it. */
const CASE = { bevel: 1.5 * MM, rim: 0.7 * MM, proud: 0.12 * MM };
/** Its snaps, out of its end: the round stud is plus, the wide open one minus. */
export const SNAP = { length: 2.6 * MM, plus: 2.9 * MM, minus: 4 * MM };

/** A leg through some points, its bends rounded. Closed at its ends when one of them is seen. */
const leg = (points: readonly Vec3[], capped = false): Piece => ({
	shape: 'tube',
	geometry: { path: rounded(points, LEG.bend), radius: LEG.radius, sides: LEG.sides, ...(capped ? { capped } : {}) },
	at: { position: [0, 0, 0] },
	material: 'metal',
	colour: INKS.tin
});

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

/** How thick a resistor's body is at a distance from its middle. */
function resistorRadius(offset: number): number {
	const d = Math.abs(offset);
	let [from, thick] = [0, RESISTOR.waist];
	for (const [to, next] of RESISTOR_HALF) {
		if (d <= to) return thick + ((next - thick) * (d - from)) / (to - from);
		[from, thick] = [to, next];
	}
	return 0;
}

/** A resistor's body about a point, along a unit direction, and its bands from the first end. */
function resistorBody(instance: Instance, centre: Vec3, direction: Vec3): Piece[] {
	const { length } = RESISTOR;
	const at = { position: centre, quaternion: turnTo(direction) };
	const half = RESISTOR_HALF.map(([y, x]) => ({ x, y }));
	const pieces: Piece[] = [
		{
			shape: 'lathe',
			geometry: { profile: [...half.map(({ x, y }) => ({ x, y: -y })).reverse(), ...half], sides: RESISTOR_SIDES },
			at,
			material: 'gloss',
			colour: BOARD_COLOURS.resistor
		}
	];
	const bands = resistorBands(Number(instance.params.resistance), Number(instance.params.tolerance));
	if (!bands) return pieces;
	// A ring that follows the body where it is, painted on it. Where the body is straight it has no middle.
	const band = (colour: string, offset: number): Piece => {
		const [from, to] = [offset - BAND.width / 2, offset + BAND.width / 2];
		const straight = resistorRadius(from) === resistorRadius(to);
		return {
			shape: 'lathe',
			geometry: {
				profile: (straight ? [from, to] : [from, offset, to]).map((y) => ({ x: resistorRadius(y) + BAND.proud, y })),
				sides: RESISTOR_SIDES
			},
			at,
			material: 'gloss',
			colour
		};
	};
	bands.value.forEach((colour, i) => pieces.push(band(BAND_INK[colour], -length / 2 + BAND.first + i * BAND.step)));
	// The tolerance is set apart, by the other end.
	if (bands.tolerance) pieces.push(band(BAND_INK[bands.tolerance], length / 2 - BAND.first));
	return pieces;
}

/** How far a leg goes into the body it holds, so the two meet with no gap. */
const INTO = 0.4 * MM;

/** A diode's body about a point, along a unit direction from its anode, and the band at its cathode. */
function diodeBody(instance: Instance, centre: Vec3, direction: Vec3): Piece[] {
	const { length, radius, body, band } = diodeCase(instance);
	const [half, thick] = [(length / 2) * MM, radius * MM];
	const at = { position: centre, quaternion: turnTo(direction) };
	const turned = (profile: Vec2[], colour: string): Piece => ({ shape: 'lathe', geometry: { profile, sides: RESISTOR_SIDES }, at, material: 'gloss', colour });
	const bevel = 0.25 * MM;
	const proud = thick + BAND.proud;
	return [
		turned([{ x: 0, y: -half }, { x: thick - bevel, y: -half }, { x: thick, y: bevel - half }, { x: thick, y: half - bevel }, { x: thick - bevel, y: half }, { x: 0, y: half }], body),
		turned([{ x: proud, y: half - 1.3 * MM }, { x: proud, y: half - 0.6 * MM }], band)
	];
}

function resistor(instance: Instance, legs: readonly LegPoint[]): Piece[] {
	return axial(legs, RESISTOR, (centre, direction) => resistorBody(instance, centre, direction));
}

function diode(instance: Instance, legs: readonly LegPoint[]): Piece[] {
	const { length, radius } = diodeCase(instance);
	return axial(legs, { length: length * MM, radius: radius * MM }, (centre, direction) => diodeBody(instance, centre, direction));
}

/** A body lying between its two legs, or standing on the first where they are too close. */
function axial(legs: readonly LegPoint[], { length, radius }: { length: number; radius: number }, body: (centre: Vec3, direction: Vec3) => Piece[]): Piece[] {
	const [a, b] = [legs[0].at, legs[1].at];
	const way = along(a, b);
	const top = Math.max(a[1], b[1]);
	// Too close for it to lie between them, it stands on its first leg, the other bent over to it.
	if (way.span < length + 2 * MM) {
		const foot = top + 1 * MM;
		const head = foot + length;
		const over = head + 1.5 * MM;
		return [
			leg([a, [a[0], foot + INTO, a[2]]]),
			...body([a[0], foot + length / 2, a[2]], [0, 1, 0]),
			leg([b, [b[0], over, b[2]], [a[0], over, a[2]], [a[0], head - INTO, a[2]]]),
			shadow(a[0] - radius, a[2] - radius, 2 * radius, 2 * radius, 1.2 * MM, top)
		];
	}
	const height = top + radius + 0.5 * MM;
	const centre: Vec3 = [(a[0] + b[0]) / 2, height, (a[2] + b[2]) / 2];
	const direction: Vec3 = [way.x, 0, way.z];
	const reach = length / 2 - INTO;
	const end = (side: number): Vec3 => [centre[0] + side * way.x * reach, height, centre[2] + side * way.z * reach];
	const over = (hole: Vec3): Vec3 => [hole[0], height, hole[2]];
	return [
		leg([a, over(a), end(-1)]),
		leg([b, over(b), end(1)]),
		...body(centre, direction),
		{ ...shadow(centre[0] - length / 2, centre[2] - radius, length, 2 * radius, 1.6 * MM, top), at: { position: [centre[0], top + SKIN / 2, centre[2]], quaternion: facing(way.x, way.z) } }
	];
}

/**
 * A circle with one side cut flat, as an LED's flange is by its cathode:
 * `flat` from the centre along a direction. The flat is one straight edge,
 * with no point along it.
 */
export function flangeOutline(radius: number, flat: number, toward: { x: number; z: number }): Vec2[] {
	const ring = Array.from({ length: FLANGE_SIDES }, (_, i) => {
		const angle = (i / FLANGE_SIDES) * 2 * Math.PI;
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

/** What is inside a lens: the cathode's post is the wide one with the cup that holds the die, the anode's the thin one beside it. */
function ledFrame(centre: Vec3, base: number, way: { x: number; z: number }): Piece[] {
	const turn = facing(way.x, way.z);
	const post = (offset: number, w: number, height: number): Piece => ({
		shape: 'box',
		geometry: { size: [w, height, 0.5 * MM] },
		at: { position: [centre[0] + way.x * offset, base + height / 2, centre[2] + way.z * offset], quaternion: turn },
		material: 'metal',
		colour: INKS.tin
	});
	const cup = 0.45 * MM;
	return [
		post(-1.15 * MM, 0.6 * MM, 4.3 * MM),
		post(0.75 * MM, 1.5 * MM, 3.6 * MM),
		{
			shape: 'lathe',
			geometry: {
				profile: [
					{ x: 0.5 * MM, y: 0 },
					{ x: 0.95 * MM, y: 1 * MM },
					{ x: 0.35 * MM, y: 0.45 * MM },
					{ x: 0, y: 0.45 * MM }
				],
				sides: 10
			},
			at: { position: [centre[0] + way.x * cup, base + 3.6 * MM, centre[2] + way.z * cup] },
			material: 'metal',
			colour: INKS.tin
		}
	];
}

function led(instance: Instance, legs: readonly LegPoint[]): Piece[] {
	const [anode, cathode] = legs;
	const way = along(anode.at, cathode.at);
	const plugged = legs.filter((l) => l.plugged);
	const stands = Math.max(...(plugged.length > 0 ? plugged : legs).map((l) => l.at[1]));
	const base = stands + LED.clear;
	const centre = mid(anode.at, cathode.at);
	const colour = lensInk(instance.params.colour);
	const { flange } = LED;
	// Straight up out of its hole, then over to where it goes into the flange.
	const post = (end: Vec3, side: number, capped: boolean): Piece => {
		const [x, z] = [centre[0] + side * way.x * LED.legs, centre[2] + side * way.z * LED.legs];
		const foot = Math.max(stands + 1.1 * MM, end[1] + 0.6 * MM);
		return leg([end, [end[0], foot, end[2]], [x, base - 0.9 * MM, z], [x, base + INTO, z]], capped);
	};
	// In the air the cathode's leg is seen to be the shorter one: it stops short of the surface.
	const short: Vec3 = cathode.plugged
		? cathode.at
		: [cathode.at[0], Math.min(cathode.at[1] + LED.shorter, base - LED.shorter), cathode.at[2]];
	const lens = { material: 'lens', colour, role: 'lens', clear: true } as const;
	return [
		post(anode.at, -1, !anode.plugged),
		post(short, 1, !cathode.plugged),
		...ledFrame(centre, base + flange.height * 0.6, way),
		{
			shape: 'extrude',
			geometry: { outline: flangeOutline(flange.radius, flange.flat, way), depth: flange.height },
			at: { position: [centre[0], base, centre[2]] },
			...lens
		},
		{
			shape: 'cylinder',
			geometry: { radius: LED.radius, height: LED.body, sides: LENS_SIDES, open: true },
			at: { position: [centre[0], base + flange.height + LED.body / 2, centre[2]] },
			...lens
		},
		{
			shape: 'sphere',
			geometry: { radius: LED.radius, dome: true },
			at: { position: [centre[0], base + flange.height + LED.body, centre[2]] },
			...lens
		},
		shadow(centre[0] - LED.radius, centre[2] - LED.radius, 2 * LED.radius, 2 * LED.radius, 2 * MM, stands)
	];
}

function capacitor(instance: Instance, legs: readonly LegPoint[]): Piece[] {
	const [a, b] = [legs[0].at, legs[1].at];
	const way = along(a, b);
	const top = Math.max(a[1], b[1]);
	const centre = mid(a, b);
	const { radius, thick, sides } = DISC;
	const height = top + DISC.clear + radius;
	// Each leg goes into the disc's lower edge, no further apart than the disc is wide.
	const reach = Math.min(way.span / 2, radius * 0.5);
	const into = (side: number, y: number): Vec3 => [centre[0] + side * way.x * reach, y, centre[2] + side * way.z * reach];
	// Across the line of its legs: what its two faces look along.
	const across = { x: -way.z, z: way.x };
	const pieces: Piece[] = [
		...[a, b].map((end, i) => {
			const side = i === 0 ? -1 : 1;
			return leg([end, [end[0], top + 0.7 * MM, end[2]], into(side, height - radius * 0.95), into(side, height - radius * 0.5)]);
		}),
		{
			shape: 'lathe',
			geometry: {
				profile: [
					{ x: 0, y: -thick / 2 },
					{ x: radius * 0.6, y: -thick * 0.47 },
					{ x: radius * 0.88, y: -thick * 0.33 },
					{ x: radius, y: 0 },
					{ x: radius * 0.88, y: thick * 0.33 },
					{ x: radius * 0.6, y: thick * 0.47 },
					{ x: 0, y: thick / 2 }
				],
				sides
			},
			at: { position: [centre[0], height, centre[2]], quaternion: turnTo([across.x, 0, across.z]) },
			material: 'gloss',
			colour: BOARD_COLOURS.capacitor
		},
		// Where the epoxy ran a little way down each leg.
		...[-1, 1].map((side): Piece => ({
			shape: 'lathe',
			geometry: { profile: [{ x: LEG.radius, y: 0 }, { x: 0.5 * MM, y: 0.35 * MM }, { x: 0.62 * MM, y: 1.6 * MM }], sides: 10 },
			at: { position: into(side, height - radius * 1.02) },
			material: 'gloss',
			colour: BOARD_COLOURS.capacitor
		})),
		{ ...shadow(centre[0] - radius, centre[2] - thick / 2, 2 * radius, thick, 1.5 * MM, top), at: { position: [centre[0], top + SKIN / 2, centre[2]], quaternion: facing(way.x, way.z) } }
	];
	const code = capacitorCode(Number(instance.params.capacitance));
	if (!code) return pieces;
	for (const sign of [-1, 1]) {
		const face = { x: across.x * sign, z: across.z * sign };
		// To the right of someone who looks at that face.
		const right = { x: face.z, z: -face.x };
		[...code].forEach((digit, i) => {
			const offset = (i - (code.length - 1) / 2) * DIGIT.width;
			const out = thick / 2 + 0.03 * MM;
			pieces.push({
				shape: 'quad',
				geometry: { width: DIGIT.width, depth: DIGIT.height, texture: digitLabel(Number(digit)) },
				at: {
					position: [centre[0] + right.x * offset + face.x * out, height + 0.1 * MM, centre[2] + right.z * offset + face.z * out],
					quaternion: upright(face.x, face.z)
				},
				material: 'print',
				colour: BOARD_COLOURS.ink
			});
		});
	}
	return pieces;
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
function tuckedLeg(end: Vec3, centre: Vec3, half: number, height: number): Piece {
	const clamp = (value: number, about: number) => Math.min(Math.max(value, about - half), about + half);
	const body: Vec3 = [clamp(end[0], centre[0]), height, clamp(end[2], centre[2])];
	const way = along(end, body);
	// Straight under the body it only goes up into it.
	if (way.span < 1e-6) return leg([end, [end[0], height, end[2]]]);
	return leg([end, [end[0], height, end[2]], [body[0] + way.x * INTO, height, body[2] + way.z * INTO]]);
}

function pushbutton(legs: readonly LegPoint[]): Piece[] {
	const ends = legs.map((l) => l.at);
	const centre = middleOf(ends);
	const { side, height, clear, plate, cap } = BUTTON;
	const bottom = centre[1] + clear;
	const top = bottom + height;
	const [x, z] = [centre[0], centre[2]];
	return [
		...ends.map((end) => tuckedLeg(end, centre, side / 2, bottom + 1 * MM)),
		slab(x - side / 2, z - side / 2, side, side, bottom, top, BOARD_COLOURS.button, 0.3 * MM),
		{
			shape: 'box',
			geometry: { size: [side * 0.96, plate, side * 0.96], bevel: 0.12 * MM },
			at: { position: [x, top + plate / 2, z] },
			material: 'metal',
			colour: INKS.steel
		},
		// The four studs that hold the plate down.
		...[-1, 1].flatMap((sx) =>
			[-1, 1].map((sz): Piece => ({
				shape: 'sphere',
				geometry: { radius: 0.5 * MM, dome: true, coarse: true, squash: [1, 0.5, 1] },
				at: { position: [x + sx * 2.2 * MM, top + plate, z + sz * 2.2 * MM] },
				material: 'plastic',
				colour: BOARD_COLOURS.button
			}))
		),
		{
			shape: 'lathe',
			geometry: {
				profile: [
					{ x: cap.radius, y: 0 },
					{ x: cap.radius, y: cap.height - 0.3 * MM },
					{ x: cap.radius - 0.1 * MM, y: cap.height - 0.1 * MM },
					{ x: cap.radius - 0.3 * MM, y: cap.height },
					{ x: 0, y: cap.height }
				],
				sides: 24
			},
			at: { position: [x, top + plate, z] },
			material: 'plastic',
			colour: BOARD_COLOURS.cap,
			role: 'cap'
		},
		shadow(x - side / 2, z - side / 2, side, side, 1.6 * MM, centre[1])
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
	const way = { x: Math.cos(angle), z: Math.sin(angle) };
	const [x, z] = [centre[0], centre[2]];
	return [
		...ends.map((end) => tuckedLeg(end, centre, side / 2, bottom + 1 * MM)),
		slab(x - side / 2, z - side / 2, side, side, bottom, top, BOARD_COLOURS.trimmer, 0.45 * MM),
		// The well the shaft turns in: a dark ring round it.
		{
			shape: 'lathe',
			geometry: { profile: [{ x: shaft.radius + 0.55 * MM, y: 0.04 * MM }, { x: shaft.radius - 0.2 * MM, y: 0.04 * MM }], sides: 28 },
			at: { position: [x, top, z] },
			material: 'plastic',
			colour: INKS.black
		},
		{
			shape: 'lathe',
			geometry: {
				profile: [
					{ x: shaft.radius, y: 0 },
					{ x: shaft.radius, y: shaft.height - 0.35 * MM },
					{ x: shaft.radius - 0.12 * MM, y: shaft.height - 0.1 * MM },
					{ x: shaft.radius - 0.4 * MM, y: shaft.height },
					{ x: 0, y: shaft.height }
				],
				sides: 28
			},
			at: { position: [x, top, z] },
			material: 'plastic',
			colour: BOARD_COLOURS.knob,
			role: 'shaft'
		},
		// The slot reaches further the way the wiper is, as the flat view draws it.
		{
			shape: 'box',
			geometry: { size: [slot.length, slot.height, slot.width] },
			at: {
				position: [x + way.x * 0.5 * MM, top + shaft.height - slot.height / 2 + 0.04 * MM, z + way.z * 0.5 * MM],
				quaternion: facing(way.x, way.z)
			},
			material: 'plastic',
			colour: INKS.black,
			role: 'shaft'
		},
		shadow(x - side / 2, z - side / 2, side, side, 2 * MM, centre[1])
	];
}

/** A stud with a lip a snap closes over, and a wide one open like a flower: profiles from the battery's end outward. */
const STUD = [
	{ x: SNAP.plus + 0.6 * MM, y: 0 },
	{ x: SNAP.plus + 0.6 * MM, y: 0.4 * MM },
	{ x: SNAP.plus - 0.25 * MM, y: 0.6 * MM },
	{ x: SNAP.plus - 0.25 * MM, y: 1.5 * MM },
	{ x: SNAP.plus, y: 2 * MM },
	{ x: SNAP.plus - 0.5 * MM, y: SNAP.length },
	{ x: 0, y: SNAP.length }
];
const SOCKET = [
	{ x: SNAP.minus - 0.3 * MM, y: 0 },
	{ x: SNAP.minus, y: SNAP.length },
	{ x: SNAP.minus - 0.5 * MM, y: SNAP.length },
	{ x: SNAP.minus - 0.8 * MM, y: 0.5 * MM },
	{ x: 0, y: 0.5 * MM }
];

function battery(instance: Instance, legs: readonly LegPoint[], site: PartSite): Piece[] {
	const { body } = site;
	if (!body) return [];
	const ground = site.ground ?? (() => 0);
	const { w, h } = BATTERY_BODY;
	const left = body.x - w / 2;
	const near = body.y - h / 2;
	const { bevel, rim, proud } = CASE;
	const steel = (x: number): Piece => ({
		shape: 'box',
		geometry: { size: [rim, BATTERY_HEIGHT - 0.6 * MM, h - 0.6 * MM], bevel: 0.3 * MM },
		at: { position: [x, BATTERY_HEIGHT / 2, body.y] },
		material: 'metal',
		colour: INKS.steel
	});
	const printed = { w: w - 2 * bevel - 2 * rim, d: h - 2 * bevel, h: BATTERY_HEIGHT - 2 * bevel };
	const pieces: Piece[] = [
		shadow(left, near, w, h, SHADOW_MARGIN),
		slab(left + rim * 0.6, near, w - rim * 1.2, h, 0, BATTERY_HEIGHT, BOARD_COLOURS.battery, bevel),
		steel(left + rim / 2),
		steel(left + w - rim / 2),
		{
			shape: 'quad',
			geometry: { width: printed.w, depth: printed.d, texture: label('batteryTop') },
			at: { position: [body.x, BATTERY_HEIGHT + proud / 4, body.y] },
			material: 'print',
			colour: BOARD_COLOURS.battery
		},
		...[-1, 1].map((side): Piece => ({
			shape: 'quad',
			geometry: { width: printed.w, depth: printed.h, texture: label('batterySide') },
			at: { position: [body.x, BATTERY_HEIGHT / 2, body.y + side * (h / 2 + proud / 4)], quaternion: upright(0, side) },
			material: 'print',
			colour: BOARD_COLOURS.battery
		}))
	];
	// Its voltage, on the dark part of each of those faces, as large as fits.
	const line = voltageGlyphs(Number(instance.params.voltage));
	const middle = body.x + 0.15 * printed.w;
	for (const { along, width, height, texture } of line?.glyphs ?? []) {
		const print = (face: number, at: (x: number) => Piece['at']): void => {
			const em = Math.min(face, (0.5 * printed.w) / line!.width);
			pieces.push({
				shape: 'quad',
				geometry: { width: width * em, depth: height * em, texture },
				at: at(along * em),
				material: 'print',
				colour: BOARD_COLOURS.battery
			});
		};
		print(0.5 * printed.d, (x) => ({ position: [middle + x, BATTERY_HEIGHT + proud / 2, body.y - 0.06 * printed.d] }));
		for (const side of [-1, 1]) {
			print(0.62 * printed.h, (x) => ({
				// The far side is read from behind, where the block's left is on the right.
				position: [middle + side * x, BATTERY_HEIGHT / 2, body.y + side * (h / 2 + proud / 2)],
				quaternion: upright(0, side)
			}));
		}
	}
	const snaps = batterySnaps(body);
	const leads = [
		[legs[0], snaps.plus, STUD, JUMPER_INK.red],
		[legs[1], snaps.minus, SOCKET, JUMPER_INK.black]
	] as const;
	const outward = turnTo([-1, 0, 0]);
	for (const [end, snap, profile, colour] of leads) {
		const round = profile === STUD;
		pieces.push({
			shape: 'lathe',
			geometry: round ? { profile: [...profile], sides: 24 } : { profile: [...profile], sides: 8, faceted: true },
			at: { position: [snap.x, BATTERY_HEIGHT / 2, snap.y], quaternion: outward },
			material: 'metal',
			colour: INKS.tin
		});
		// The lead is soldered to the middle of the snap.
		const joint: Vec3 = [snap.x - (round ? SNAP.length : 0.5 * MM), BATTERY_HEIGHT / 2, snap.y];
		pieces.push({
			shape: 'sphere',
			geometry: { radius: 1.1 * MM, dome: true, coarse: true },
			at: { position: joint, quaternion: outward },
			material: 'metal',
			colour: INKS.steel
		});
		const out = round ? 1.6 * MM : SNAP.length + 1.6 * MM;
		// An end past the block's own end is reached round its corner, the lead from further along outside the other.
		const ahead = end.at[2] < body.y;
		const clear = (round === ahead ? 5 : 8.5) * MM;
		// One that goes up on a board does not sag first: it is on its way up at the corner.
		const height = end.at[1] > 5 * MM ? BATTERY_HEIGHT / 2 + 2.5 * MM : 5 * MM;
		const corner: Vec3 = [left - clear, height, ahead ? near - 2 * MM : near + h + 2 * MM];
		const path = leadPath(joint, [-out, 0, 0], end.at, ground, end.at[0] > left - clear ? corner : undefined);
		pieces.push(wireTube(path, colour, { from: false, to: true }));
		pieces.push(...plugPieces(end.at));
	}
	return pieces;
}

/** A small transistor's case. Seen from its flat side, its legs are 1, 2 and 3 from the left. */
function to92(legs: readonly LegPoint[]): Piece[] {
	const [first, last] = [legs[0].at, legs[legs.length - 1].at];
	const way = along(first, last);
	const stands = Math.max(...legs.map((l) => l.at[1]));
	const base = stands + TO92.clear;
	const centre = mid(first, last);
	const { radius, height } = TO92;
	return [
		...legs.map((l, i) => {
			const side = (i - (legs.length - 1) / 2) * TO92.legs;
			const [x, z] = [centre[0] + side * way.x, centre[2] + side * way.z];
			return leg([l.at, [l.at[0], stands + 1 * MM, l.at[2]], [x, base - 0.8 * MM, z], [x, base + INTO, z]], !l.plugged);
		}),
		{
			shape: 'extrude',
			geometry: { outline: flangeOutline(radius, TO92.flat, { x: -way.z, z: way.x }), depth: height },
			at: { position: [centre[0], base, centre[2]] },
			material: 'plastic',
			colour: BOARD_COLOURS.chip
		},
		shadow(centre[0] - radius, centre[2] - radius, 2 * radius, 2 * radius, 1.5 * MM, stands)
	];
}

/**
 * A placed part as pieces, from its legs in its footprint's order. Empty for
 * a kind with no model.
 */
export function partPieces(instance: Instance, legs: readonly LegPoint[], site: PartSite = {}): Piece[] {
	switch (instance.kind) {
		case 'resistor':
			return resistor(instance, legs);
		case 'diode':
			return diode(instance, legs);
		case 'led':
			return led(instance, legs);
		case 'capacitor':
			return capacitor(instance, legs);
		case 'pushbutton':
			return pushbutton(legs);
		case 'potentiometer':
			return potentiometer(instance, legs);
		case 'temperature':
		case 'npn':
		case 'pnp':
		case 'nmos':
			return to92(legs);
		case 'battery':
			return battery(instance, legs, site);
	}
	return [];
}
