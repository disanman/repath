import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** Where wasm-pack leaves the engine: built once, for the app and for this. */
const ENGINE = path('../web/src/lib/wasm/repath_bg.wasm');

export default defineConfig({
	publicDir: false,
	resolve: {
		alias: {
			$lib: path('../web/src/lib'),
			$cli: path('./src'),
			// For the suite, which is outside this folder and so finds no package by itself.
			'@modelcontextprotocol/client/stdio': path('./node_modules/@modelcontextprotocol/client/dist/stdio.mjs'),
			'@modelcontextprotocol/client': path('./node_modules/@modelcontextprotocol/client/dist/index.mjs')
		}
	},
	// One file with everything in it, so that running it needs no install.
	ssr: { noExternal: true },
	build: {
		ssr: path('./src/repath.ts'),
		target: 'node22',
		minify: false,
		rolldownOptions: { output: { entryFileNames: 'repath.mjs', banner: '#!/usr/bin/env node' } }
	},
	plugins: [
		{
			name: 'copy-engine',
			closeBundle: () => copyFileSync(ENGINE, path('./dist/repath_bg.wasm'))
		}
	],
	test: {
		// The suite is private and mounted at `tests/`; see CONTRIBUTING.md.
		include: ['../tests/cli/**/*.test.ts'],
		environment: 'node',
		// The same reason as in web/vitest.config.ts: a hang, not a slow machine.
		testTimeout: 30_000
	}
});
