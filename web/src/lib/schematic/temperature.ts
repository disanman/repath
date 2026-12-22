/**
 * The analog temperature sensors of the first Arduino lessons: three legs, and
 * a voltage that rises 10 mV with each degree.
 *
 * Figures from the makers' datasheets: Analog Devices TMP35/TMP36/TMP37, and
 * Texas Instruments LM35 (SNIS159H).
 */

export const TEMPERATURE_KIND = 'temperature';

export interface TemperatureSensor {
	/** Volts at 0 °C. */
	zero: number;
	/** Volts for each degree. */
	perDegree: number;
	/** The lowest voltage the output goes to. */
	low: number;
	/** How far below the supply it stops, in junctions of about 0.65 V. */
	junctions: number;
	/** What the sensor itself draws, in amps. */
	quiescent: number;
	/** The most the output gives, in amps, shorted. */
	limit: number;
}

export const TEMPERATURE_SENSORS: Readonly<Record<string, TemperatureSensor>> = {
	// 750 mV at 25 °C, 100 mV to 2 V, from a supply of 2.7 V up. The supply
	// current is the datasheet's most, which is the only figure it gives.
	TMP36: { zero: 0.5, perDegree: 0.01, low: 0.1, junctions: 1, quiescent: 50e-6, limit: 250e-6 },
	// 250 mV at 25 °C. On one supply it cannot go below 0 V, so not below 0 °C.
	LM35: { zero: 0, perDegree: 0.01, low: 0, junctions: 2, quiescent: 56.2e-6, limit: 10e-3 }
};

/** The junction the output stage is fed through: 0.65 V at the 100 µA these parts run on. */
export const TEMPERATURE_JUNCTION = 1.2e-15;

/**
 * How fast the output follows, as its amplifier's bandwidth in hertz: a TMP36
 * is within 1 °C half a millisecond after it is powered. The time the case
 * takes to warm, which is minutes in still air, is not modelled.
 */
export const TEMPERATURE_BANDWIDTH = 1500;
/** And how fast at most, in volts a second. */
export const TEMPERATURE_SLEW = 2000;

export const COLDEST = -40;
export const HOTTEST = 125;

export function sensorOf(part: unknown): TemperatureSensor {
	return TEMPERATURE_SENSORS[String(part)] ?? TEMPERATURE_SENSORS.TMP36;
}

/** What the output asks for at a temperature, before its supply has a say. */
export function sensorVoltage(sensor: TemperatureSensor, celsius: number): number {
	return Math.max(sensor.zero + sensor.perDegree * celsius, sensor.low);
}
