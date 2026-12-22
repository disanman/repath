// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}

	/** Set at build time by `define` in vite.config.ts; absent under other configs. */
	const __APP_VERSION__: string | undefined;
	const __APP_COMMIT__: string | undefined;
}

export {};
