/** The engine, loaded from the file beside the program. */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initSync } from '$lib/wasm/repath.js';

let loaded = false;

/**
 * Load the engine once. The app's own loader then finds it there and does nothing.
 *
 * `file` is for running from source, where it is not beside anything.
 */
export function loadEngine(file = fileURLToPath(new URL('./repath_bg.wasm', import.meta.url))): void {
	if (loaded) return;
	initSync({ module: readFileSync(file) });
	loaded = true;
}
