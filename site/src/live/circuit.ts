/**
 * The circuit this page is.
 *
 * One drawing, one netlist, one run: a switch into a ringing LC, a gate that
 * reads the ring, a counter that counts what the gate says, an Arduino Uno on
 * the same wire, and a lamp at the foot of the page on the Uno's output. The
 * parts are the app's own and so is the way they are joined, so the share link
 * made from it is this drawing.
 *
 * It is drawn in four clusters, which the page puts beside the text they belong
 * to. Where a cluster lands depends on the window; what is connected to what
 * does not, so the run goes on while the page is laid out again.
 */

import { registerBlocks } from '$lib/schematic/blocks';
import {
	defaultParams,
	definitionFor,
	pinPosition,
	type BlockDef,
	type Instance,
	type Point,
	type Rotation,
	type Schematic,
	type Wire
} from '$lib/schematic/model';

/** The clusters, in the order the signal goes through them, with the room each takes in drawing units. */
export const RIGS = {
	ring: { w: 340, h: 220 },
	count: { w: 340, h: 270 },
	uno: { w: 530, h: 470 },
	lamp: { w: 60, h: 210 }
} as const;

export type RigName = keyof typeof RIGS;
/** Where each cluster's corner is, and the lanes the wires between them take. */
export interface Placement {
	at: Record<RigName, Point>;
	/** The way from one cluster to the next: the corners between its two ends. */
	lanes: { toCount: Point[]; toUno: Point[]; toLamp: Point[] };
}

/** Where a wire leaves or enters a cluster, in the cluster's own units. */
export const EXITS = {
	ring: { x: 330, y: 100 },
	countIn: { x: 20, y: 10 },
	countOut: { x: 20, y: 210 },
	unoIn: { x: 416, y: 10 },
	unoOut: { x: 356, y: 460 },
	lampIn: { x: 30, y: 10 }
} as const;

export const R1 = { least: 1, most: 47, start: 1.5 } as const;
export const L1 = 1e-3;
export const C1 = 2.2e-6;
export const SUPPLY = 5;
/** What the changeover contact adds in series: its closed resistance, as the app's switch has it. */
export const CONTACT_OHMS = 0.1;

/** The same drawing set close, for the app: on the page it is as long as the page. */
export const COMPACT: Placement = {
	at: { ring: { x: 0, y: 0 }, count: { x: 440, y: 0 }, uno: { x: 200, y: 420 }, lamp: { x: 780, y: 520 } },
	lanes: {
		toCount: [{ x: 330, y: -20 }, { x: 460, y: -20 }],
		toUno: [{ x: 460, y: 330 }, { x: 616, y: 330 }],
		toLamp: [{ x: 556, y: 910 }, { x: 750, y: 910 }, { x: 750, y: 510 }, { x: 810, y: 510 }]
	}
};

let made = 0;
const part = (
	kind: string,
	name: string,
	x: number,
	y: number,
	rotation: Rotation = 0,
	params: Record<string, number | string> = {},
	labels?: Instance['labels']
): Instance => ({
	id: `p${++made}`,
	kind,
	name,
	x,
	y,
	rotation,
	params: { ...(kind.startsWith('b:') ? {} : defaultParams(kind)), ...params },
	...(labels ? { labels } : {})
});
const wire = (points: Point[]): Wire => ({ id: `w${++made}`, points });

const pin = (instance: Instance, name: string): Point => {
	const found = definitionFor(instance).pins.find((p) => p.name === name);
	if (!found) throw new Error(`${instance.name} has no pin ${name}`);
	return pinPosition(instance, found);
};

/**
 * A decade counter and its digit's decoder, boxed up as one part: a 7490, a
 * 4511 and seven resistors. It opens in the app with a double click.
 */
function counterBlock(): BlockDef {
	const instances: Instance[] = [];
	const wires: Wire[] = [];
	const label = (net: string, x: number, y: number, rotation: Rotation = 0) =>
		instances.push(part('label', `NET${made}`, x, y, rotation, { net }));

	const counter = part('ic:7490', 'U1', 0, 0);
	const decoder = part('ic:4511', 'U2', 260, 0);
	instances.push(counter, decoder);
	const name = (chip: Instance, legs: Record<string, string>) => {
		for (const [leg, net] of Object.entries(legs)) {
			const at = pin(chip, leg);
			const side = at.x < chip.x ? -1 : 1;
			wires.push(wire([at, { x: at.x + side * 20, y: at.y }]));
			label(net, at.x + side * 20, at.y, side < 0 ? 180 : 0);
		}
	};
	// Both resets held low, and QA fed back to the divide-by-five: a decade.
	name(counter, {
		CKA: 'CLK', CKB: 'A', R01: 'GND', R02: 'GND', R91: 'GND', R92: 'GND',
		VCC: 'VCC', GND: 'GND', QA: 'A', QB: 'B', QC: 'C', QD: 'D'
	});
	name(decoder, {
		A: 'A', B: 'B', C: 'C', D: 'D', LT: 'VCC', BI: 'VCC', LE: 'GND', VDD: 'VCC', VSS: 'GND',
		a: 'SA', b: 'SB', c: 'SC', d: 'SD', e: 'SE', f: 'SF', g: 'SG'
	});

	instances.push(part('supply', 'PWR1', 130, -150, 0, { voltage: SUPPLY, net: 'VCC' }));
	wires.push(wire([{ x: 130, y: -140 }, { x: 130, y: -130 }]));
	label('VCC', 130, -130);
	instances.push(part('port', 'CLK', -180, -120, 0, { flow: 'in' }));
	wires.push(wire([{ x: -180, y: -120 }, { x: -150, y: -120 }]));
	label('CLK', -150, -120);
	for (const [i, segment] of [...'abcdefg'].entries()) {
		const y = -90 + i * 30;
		instances.push(part('resistor', `R${i + 1}`, 470, y, 0, { resistance: 330 }));
		label(`S${segment.toUpperCase()}`, 420, y, 180);
		instances.push(part('port', segment, 520, y, 180, { flow: 'out' }));
		wires.push(wire([{ x: 420, y }, { x: 440, y }]), wire([{ x: 500, y }, { x: 520, y }]));
	}
	return { id: 'counter', name: 'Counter', instances, wires };
}

const shift = (points: readonly Point[], by: Point): Point[] => points.map((p) => ({ x: p.x + by.x, y: p.y + by.y }));

/** Drop what repeats: two lanes that meet share their corner. */
function path(...points: Point[]): Point[] {
	return points.filter((p, i) => i === 0 || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
}

/** The whole drawing, with its clusters where the page has room for them. */
export function drawPage(place: Placement, ohms: number, firmware: string, sketch: string): Schematic {
	made = 0;
	const { at, lanes } = place;
	const block = counterBlock();
	const instances: Instance[] = [];
	const wires: Wire[] = [];
	const add = (rig: RigName, ...parts: Instance[]) => {
		for (const p of parts) {
			p.x += at[rig].x;
			p.y += at[rig].y;
			instances.push(p);
		}
	};
	const run = (rig: RigName, ...points: Array<[number, number]>) =>
		wires.push(wire(shift(points.map(([x, y]) => ({ x, y })), at[rig])));

	// The switch stands on end: its contacts are at the top, 5 V and ground, and
	// what it picks leaves from the foot.
	const s1 = part('spdt', 'S1', 40, 60, 270, { bounce: 0, r_on: CONTACT_OHMS }, { name: { x: -58, y: 0 } });
	add(
		'ring',
		part('supply', 'PWR1', 30, 10, 0, { voltage: SUPPLY, net: 'VCC' }),
		s1,
		// What the wire falls back through: near the ring's critical value, so letting go is quiet.
		part('resistor', 'R3', 100, 30, 0, { resistance: 47 }),
		part('ground', 'GND1', 150, 50),
		part('resistor', 'R1', 120, 100, 0, { resistance: ohms }),
		part('inductor', 'L1', 200, 100, 0, { inductance: L1 }),
		part('capacitor', 'C1', 250, 140, 90, { capacitance: C1 }),
		part('ground', 'GND2', 250, 190)
	);
	run('ring', [30, 20], [30, 30]);
	run('ring', [50, 30], [70, 30]);
	run('ring', [130, 30], [150, 30], [150, 40]);
	run('ring', [40, 90], [40, 100], [90, 100]);
	run('ring', [150, 100], [170, 100]);
	run('ring', [230, 100], [250, 100]);
	run('ring', [250, 100], [250, 110]);
	run('ring', [250, 170], [250, 180]);

	// The ring goes on down the page as it is: an analog wire into a logic gate.
	const out = shift([{ x: 250, y: 100 }, EXITS.ring], at.ring);
	const gate = shift([EXITS.countIn, { x: 20, y: 30 }], at.count);
	wires.push(wire(path(...out, ...lanes.toCount, ...gate)));

	const schematic: Schematic = { instances, wires, blocks: [block] };
	registerBlocks(schematic);

	add(
		'count',
		part('not', 'U1', 20, 60, 90),
		part('b:counter', 'B1', 130, 160, 0, {}, { name: { x: -96, y: -94 } }),
		part('display7', 'DS1', 280, 165, 0, { colour: 'red' }),
		part('ground', 'GND3', 280, 247)
	);
	const boxed = instances.find((i) => i.name === 'B1')!;
	const digit = instances.find((i) => i.name === 'DS1')!;
	run('count', [20, 90], [20, 150], [80, 150]);
	run('count', [280, 227], [280, 237]);
	// The box's pins are twice as far apart as the digit's, so the wires close in:
	// the outer ones turn last, and none of them cross.
	for (const [i, segment] of [...'abcdefg'].entries()) {
		const from = pin(boxed, segment);
		const to = pin(digit, segment);
		const column = from.x + 10 * (1 + Math.abs(i - 4)) - (i < 4 ? 10 : 0);
		wires.push(wire(path(from, { x: column, y: from.y }, { x: column, y: to.y }, to)));
	}

	add('uno', part('ic:ArduinoUno', 'U2', 276, 240, 0, { firmware, sketch }));
	const uno = instances.find((i) => i.name === 'U2')!;
	wires.push(
		wire(
			path(
				...shift([{ x: 20, y: 150 }, EXITS.countOut], at.count),
				...lanes.toUno,
				...shift([EXITS.unoIn], at.uno),
				pin(uno, 'D2')
			)
		)
	);

	add(
		'lamp',
		part('resistor', 'R2', 30, 60, 90, { resistance: 330 }),
		part('led', 'D1', 30, 130, 90, { colour: 'green' }),
		part('ground', 'GND4', 30, 180)
	);
	run('lamp', [30, 90], [30, 100]);
	run('lamp', [30, 160], [30, 170]);
	wires.push(
		wire(
			path(
				pin(uno, 'A0'),
				...shift([EXITS.unoOut], at.uno),
				...lanes.toLamp,
				...shift([EXITS.lampIn, { x: 30, y: 30 }], at.lamp)
			)
		)
	);

	return schematic;
}
