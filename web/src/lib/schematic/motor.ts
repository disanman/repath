/**
 * A brushed DC motor: how it is drawn, and the circuit it is to the engine.
 *
 * Three laws make one. The winding is a resistance and an inductance. Turning,
 * it gives a voltage against the supply, in proportion to its speed. Its
 * current gives a torque, in the same proportion, which turns the rotor
 * against its friction and the load.
 *
 * The rotor is a circuit too, on a node whose voltage is the speed: a
 * capacitor for its inertia, a current in for the torque, and a current out
 * for what holds it back. That last one is the same at any speed and is none
 * at rest, which is dry friction, so a load can hold the motor still.
 *
 * All of it comes from four figures on a datasheet: the rated voltage, the
 * speed and the current with no load, and the current when held.
 */

export const MOTOR_KIND = 'motor';

/**
 * Radians a second for each volt on the engine's speed node. Its friction comes
 * on over the first volt, so a stalled motor creeps by some of this: 20 r/min.
 */
export const SPEED_PER_VOLT = 4;
/** The resistor on the speed node that the drawing reads the speed from, in ohms. */
const SPEED_SENSE = 1e9;

/**
 * Where the losses in the iron overtake the winding's inductance, in hertz. High
 * for a small motor, so the loss is on the low side; without any, a winding whose
 * current has stopped rings against its diode for hundreds of cycles.
 */
const LOSS_CORNER = 300e3;

const RPM = 60 / (2 * Math.PI);

/** Whether an unknown of a run is a motor's speed, which is no voltage of the circuit's. */
export const isSpeed = (unknown: string) => unknown.endsWith('__speed)');

/** The speed in r/min, from the current of the sensing resistor. */
export const motorSpeed = (sensed: number) => sensed * SPEED_SENSE * SPEED_PER_VOLT * RPM;

/** The most the panel's load goes to, in mN·m: more than holds the default motor. */
export const LOAD_MOST = 3;

export interface MotorRating {
	voltage: number;
	/** With no load: r/min and amps. */
	speed: number;
	current: number;
	/** Amps when it is held still. */
	stall: number;
	inductance: number;
	/** Seconds to 63 % of its speed. */
	spinUp: number;
}

/** What the figures of a datasheet make of the motor. */
export function motorConstants(rating: MotorRating) {
	const resistance = rating.voltage / rating.stall;
	// With no load nearly all of the supply is the voltage its own turning gives.
	const back = Math.max(rating.voltage - rating.current * resistance, 1e-3 * rating.voltage);
	/** Volts for each rad/s, which is also N·m for each amp. */
	const constant = back / (rating.speed / RPM);
	const inertia = (rating.spinUp * constant * constant) / resistance;
	return { resistance, constant, inertia };
}

/** The engine's components for motor `name` between two nodes, with a load in mN·m. */
export function motorComponents(name: string, plus: string, minus: string, rating: MotorRating, load: number) {
	const { resistance, constant, inertia } = motorConstants(rating);
	const [wound, turning, speed] = [`${name}__wound`, `${name}__turning`, `${name}__speed`];
	return [
		{ type: 'resistor', name, a: plus, b: wound, resistance },
		{ type: 'inductor', name: `${name}:l`, a: wound, b: turning, inductance: rating.inductance },
		{ type: 'resistor', name: `${name}:iron`, a: wound, b: turning, resistance: 2 * Math.PI * LOSS_CORNER * rating.inductance },
		{
			type: 'vcvs',
			name: `${name}:emf`,
			plus: turning,
			minus,
			control_plus: speed,
			control_minus: 'gnd',
			gain: constant * SPEED_PER_VOLT
		},
		// The rotor, with everything divided by the constant: a torque is the current that gives it.
		{
			type: 'vccs',
			name: `${name}:torque`,
			plus: 'gnd',
			minus: speed,
			control_plus: plus,
			control_minus: wound,
			transconductance: 1 / resistance
		},
		{ type: 'capacitor', name: `${name}:rotor`, a: speed, b: 'gnd', capacitance: (inertia * SPEED_PER_VOLT) / constant },
		{ type: 'supply_current', name: `${name}:load`, plus: speed, minus: 'gnd', current: rating.current + (load * 1e-3) / constant },
		{ type: 'resistor', name: `${name}:speed`, a: speed, b: 'gnd', resistance: SPEED_SENSE }
	];
}

// ---- geometry ------------------------------------------------------------

export const MOTOR_RADIUS = 18;
