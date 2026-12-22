import { locale } from '$lib/i18n/locale.svelte';

// The engine is a WebAssembly module that only exists in the browser, and the
// schematic lives entirely in client state, so there is nothing to render on a
// server. Prerender the shell and hand off.
export const prerender = true;
export const ssr = false;

/** The page waits for its language: shown first in English, it would change under the reader. */
export const load = () => locale.start();
