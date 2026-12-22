/**
 * Where the app finds an example by its id.
 *
 * `examples.ts` puts itself here when a page loads it. The app's state asks
 * here and does not import it: an embed has the state and never an example,
 * and all of their programs and sketches were a tenth of its download.
 */

import type { Example } from './examples';

let find: ((id: string) => Example) | null = null;

export function shelve(byId: (id: string) => Example): void {
	find = byId;
}

export function exampleFor(id: string): Example {
	if (!find) throw new Error('This page has no examples.');
	return find(id);
}
