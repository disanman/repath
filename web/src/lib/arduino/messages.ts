// What the Arduino compiler says, put the way someone writing a sketch would want it.

import { later } from '../i18n';

/** The libraries a sketch can include, for the message when it names another. */
export const LIBRARIES = ['EEPROM', 'LiquidCrystal_I2C', 'SPI', 'Servo', 'SoftwareSerial', 'Wire'];

/** The compiler's messages, with a missing library said plainly first. */
export function explain(error: string, includes: string[]): string {
	const missing = error.match(/fatal error: ([^:\n]+): No such file or directory/)?.[1];
	if (!missing || !includes.includes(missing)) return error;
	return later(
		'Library not found: {library}. The libraries that can be used here are {libraries}, and the Arduino core.\n\n{details}',
		{ library: missing, libraries: LIBRARIES.join(', '), details: error }
	);
}

/** The linker's complaint about a sketch too big for the chip, said the way the Arduino IDE says it. */
export function tooBig(message: string): string | undefined {
	const data = /region [`']?data'? overflowed by (\d+) bytes|not within region [`']?data/.exec(message);
	const text = /region [`']?text'? overflowed by (\d+) bytes|not within region [`']?text/.exec(message);
	if (text) {
		return (
			`Sketch too big: it needs ${text[1] ? `${text[1]} bytes more than` : 'more than'} the Uno's 32,768 bytes of flash. ` +
			`Make it smaller, or use less text and fewer tables.\n\n${message}`
		);
	}
	if (data) {
		return (
			`Not enough memory: the sketch's global variables need ${data[1] ? `${data[1]} bytes more than` : 'more than'} ` +
			`the Uno's 2,048 bytes of RAM. Make arrays smaller, or keep constant text in flash with F("...").\n\n${message}`
		);
	}
	return undefined;
}
