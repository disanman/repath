/**
 * The two cases a small diode comes in, for both views of the board.
 *
 * Dimensions in millimetres, from the package outlines: DO-35 for the glass
 * signal diodes, DO-41 for the 1 A rectifiers and the 1 W zeners.
 */

import type { Instance } from '../schematic/model';
import { BOARD_COLOURS } from './colours';

export interface DiodeCase {
	length: number;
	radius: number;
	body: string;
	band: string;
}

const GLASS: DiodeCase = { length: 3.9, radius: 0.95, body: BOARD_COLOURS.glass, band: BOARD_COLOURS.bandOnGlass };
const MOULDED: DiodeCase = { length: 5.2, radius: 1.35, body: BOARD_COLOURS.chip, band: BOARD_COLOURS.bandOnBlack };

/** The case of a diode, by the part its preset is. */
export function diodeCase(instance: Instance): DiodeCase {
	return ['silicon', 'germanium'].includes(String(instance.params.model ?? 'silicon')) ? GLASS : MOULDED;
}
