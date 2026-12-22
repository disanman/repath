/**
 * How much of a serial log is kept on screen, in characters: a sketch printing
 * millis() ten times a second fills it in a few minutes, and nobody scrolls
 * back further than that in a monitor.
 */
const SERIAL_KEPT = 8_000;

/**
 * Bytes as a serial monitor shows them: printable ASCII as itself, a newline
 * as a line break, and the carriage return `println` sends before it dropped.
 * Anything else is shown as a middle dot rather than dropped, so a sketch
 * sending binary does not look like one sending nothing.
 */
export function appendSerial(text: string, bytes: readonly number[]): string {
	let added = '';
	for (const byte of bytes) {
		if (byte === 0x0a || byte === 0x09 || (byte >= 0x20 && byte < 0x7f)) {
			added += String.fromCharCode(byte);
		} else if (byte !== 0x0d) {
			added += '·';
		}
	}
	const joined = text + added;
	return joined.length > SERIAL_KEPT ? joined.slice(joined.length - SERIAL_KEPT) : joined;
}
