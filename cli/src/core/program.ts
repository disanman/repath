/** Programs in the microcontrollers of a circuit: a sketch, and the HEX file made from it. */

import { DEFAULT_CLOCK, FLASH_BYTES } from '$lib/schematic/chips-mcu';
import { readFirmware } from '$lib/schematic/firmware';
import type { Instance } from '$lib/schematic/model';
import { withParams, type Circuit } from './circuit';
import { choices, refuse } from './faults';

export interface ProgramOf {
	/** Bytes of the chip's flash it takes. */
	bytes: number;
	sketch?: string;
}

const isProgrammable = (part: Instance) => 'firmware' in part.params;

/** What each microcontroller holds, for those that hold something. */
export function programsIn({ parts }: Circuit): Record<string, ProgramOf> {
	return Object.fromEntries(
		parts.filter((part) => isProgrammable(part) && String(part.params.firmware).trim() !== '').map((part) => {
			const sketch = String(part.params.sketch ?? '');
			const { bytes } = readFirmware(String(part.params.firmware), FLASH_BYTES);
			return [part.name, { bytes, ...(sketch ? { sketch } : {}) }];
		})
	);
}

/** The microcontroller meant: the one named, or the only one there is. */
export function chipToProgram({ parts }: Circuit, name?: string): { name: string; clock: number } {
	const chips = parts.filter(isProgrammable);
	const names = chips.map((chip) => chip.name);
	if (chips.length === 0) {
		refuse({ code: 'no_chip', at: 'part', message: 'Nothing here runs a program. Add an ic:ArduinoUno or an ic:ATmega328P first.' });
	}
	const chip = name === undefined && chips.length === 1 ? chips[0] : chips.find((other) => other.name === name);
	if (!chip) {
		refuse({
			code: name === undefined ? 'missing_field' : 'unknown_part',
			at: 'part',
			message:
				name === undefined ? 'There is more than one microcontroller. Say which.' : `${name} is not a microcontroller of this circuit.`,
			...(name === undefined ? { valid: names } : choices(name, names))
		});
	}
	return { name: chip!.name, clock: Number(chip!.params.frequency ?? DEFAULT_CLOCK) };
}

/** Put a program in a chip. Nothing else of the document changes. */
export function program(circuit: Circuit, name: string, { hex, sketch }: { hex: string; sketch?: string }): { text: string; bytes: number } {
	const { bytes, problem } = readFirmware(hex, FLASH_BYTES);
	if (problem || bytes === 0) {
		refuse({ code: 'bad_hex', at: 'hex', message: problem ? `This is not Intel HEX the chip can hold: ${problem}.` : 'The program is empty.' });
	}
	// A sketch of an earlier program would be shown as this one's.
	return { text: withParams(circuit, name, { firmware: hex, sketch: sketch ?? '' }), bytes };
}
