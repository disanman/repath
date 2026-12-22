/**
 * Running a circuit and answering questions about the run. Never the samples
 * themselves, which are the wrong thing to read.
 */

import { simulateAc, type AcAnswer } from './ac';
import type { Circuit } from './circuit';
import { simulateDc, type DcAnswer } from './dc';
import { analysisOf } from './language';
import type { Held } from './limits';
import type { Asked } from './question';
import { simulateTransient, type Stop, type TransientAnswer } from './transient';

export type Answer = Held<TransientAnswer> | Held<AcAnswer> | Held<DcAnswer>;

/** Run a circuit the way it was asked to be, or the way its file says. The engine has to be loaded. */
export async function simulate(circuit: Circuit, asked: Asked, shouldStop?: Stop): Promise<Answer> {
	switch (asked.analysis ?? analysisOf(circuit.settings.analysis)) {
		case 'ac':
			return simulateAc(circuit, asked);
		case 'dc':
			return simulateDc(circuit, asked);
		case 'transient':
			return simulateTransient(circuit, asked, shouldStop);
	}
}
