/** The ring as a circuit of its own, behind a source that steps: a hand on a switch has no formula. */

import { compileSchematic } from '$lib/schematic/netlist';
import { defaultParams, type Instance, type Rotation, type Schematic, type Wire } from '$lib/schematic/model';
import { C1, L1, SUPPLY } from './values';

const PERIOD = 20e-3;

/** The circuit, to be solved here or opened in the app. */
export function checkCircuit(ohms: number): Schematic {
	let made = 0;
	const part = (kind: string, name: string, x: number, y: number, rotation: Rotation, params = {}): Instance => ({
		id: `c${++made}`,
		kind,
		name,
		x,
		y,
		rotation,
		params: { ...defaultParams(kind), ...params }
	});
	const wire = (...points: Array<[number, number]>): Wire => ({
		id: `c${++made}`,
		points: points.map(([x, y]) => ({ x, y }))
	});
	return {
		instances: [
			part('vsource', 'V1', 0, 40, 0, { waveform: 'pulse', value: SUPPLY, offset: 0, frequency: 1 / PERIOD, duty: 0.5 }),
			part('ground', 'GND1', 0, 90, 0),
			part('resistor', 'R1', 70, 0, 0, { resistance: ohms }),
			part('inductor', 'L1', 160, 0, 0, { inductance: L1 }),
			part('capacitor', 'C1', 220, 40, 90, { capacitance: C1 }),
			part('ground', 'GND2', 220, 90, 0)
		],
		wires: [
			wire([0, 10], [0, 0], [40, 0]),
			wire([0, 70], [0, 80]),
			wire([100, 0], [130, 0]),
			wire([190, 0], [220, 0], [220, 10]),
			wire([220, 70], [220, 80])
		]
	};
}

export function checkNetlist(ohms: number): unknown {
	const { netlist, errors } = compileSchematic(checkCircuit(ohms));
	if (!netlist) throw new Error(errors.join(' '));
	return netlist;
}
