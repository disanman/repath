/**
 * The HC-SR04 ultrasonic distance sensor: how it is drawn, and what it draws
 * from its supply.
 *
 * The engine (`ultrasonic` in repath-core) times the pulse on TRIG and answers
 * on ECHO. The distance is set by hand, as a temperature is, and reaches the
 * engine as the level of a source, so moving it does not start the run again.
 *
 * Figures from the module's manual (Cytron, V1.0).
 */

import type { Vec2 } from '$lib/canvas';

export const ULTRASONIC_KIND = 'ultrasonic';

/** What it draws from 5 V while it works, in amps. */
export const ULTRASONIC_SUPPLY_CURRENT = 15e-3;

/** The range, in centimetres. Farther, no echo comes back. */
export const NEAREST_CM = 2;
export const FARTHEST_CM = 400;
/** The most the panel sets: past the range, for "nothing in front". */
export const DISTANCE_MOST_CM = 450;

/** Volts on the engine's distance node for each centimetre: 1 V is a metre. */
export const VOLTS_PER_CM = 0.01;

/** The engine's device for sensor `name`, beside the load under the name itself. */
export const ultrasonicDeviceName = (name: string) => `${name}:sonar`;

// ---- geometry ------------------------------------------------------------

/** The header along the bottom, left to right, as printed. */
export const ULTRASONIC_LEGS = ['VCC', 'TRIG', 'ECHO', 'GND'] as const;
export const ULTRASONIC_LEG_Y = 50;
export const ultrasonicLegX = (index: number) => index * 20 - 30;

/** The circuit board, 45 mm by 20 mm, and the two transducers: T sends, R hears. */
export const ULTRASONIC_BOARD = { x: -60, y: -30, w: 120, h: 60 };
export const TRANSDUCERS: ReadonlyArray<Vec2 & { name: string }> = [
	{ x: -36, y: -8, name: 'T' },
	{ x: 36, y: -8, name: 'R' }
];
export const TRANSDUCER_RADIUS = 18;
