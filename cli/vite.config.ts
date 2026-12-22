import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** Where wasm-pack leaves the engine: built once, for the app and for this. */
const ENGINE = path('../web/src/lib/wasm/repath_bg.wasm');
/** What the app writes on a circuit with. */
const FONT = path('../web/node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2');

export default defineConfig({
	publicDir: false,
	resolve: {
		alias: [
			{ find: '$lib', replacement: path('../web/src/lib') },
			{ find: '$cli', replacement: path('./src') },
			// For the suite, which is outside this folder and so finds no package by itself.
			...['', '/stdio', '/validators/ajv'].map((entry) => ({
				find: new RegExp(`^@modelcontextprotocol/client${entry}$`),
				replacement: path(`./node_modules/@modelcontextprotocol/client/dist${entry || '/index'}.mjs`)
			})),
			{ find: /^zod$/, replacement: path('./node_modules/zod/index.js') }
		]
	},
	// One file with everything in it, so that running it needs no install. The canvas cannot be: it is a native
	// program. Without it there are no pictures, and the rest works.
	ssr: { noExternal: true, external: ['@napi-rs/canvas'] },
	build: {
		ssr: path('./src/repath.ts'),
		target: 'node22',
		minify: false,
		rolldownOptions: { output: { entryFileNames: 'repath.mjs', banner: '#!/usr/bin/env node' } }
	},
	plugins: [
		{
			name: 'copy-what-is-loaded',
			closeBundle: () => {
				copyFileSync(ENGINE, path('./dist/repath_bg.wasm'));
				copyFileSync(FONT, path('./dist/geist-mono.woff2'));
			}
		}
	],
	test: {
		// The suite is private and mounted at `tests/`; see CONTRIBUTING.md.
		include: ['../tests/cli/**/*.test.ts'],
		environment: 'node',
		// The same reason as in web/vitest.config.ts: a hang, not a slow machine.
		testTimeout: 30_000,
		hookTimeout: 30_000
	}
});
