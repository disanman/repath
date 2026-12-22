import { createReadStream, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { listed } from '../site/session/tell.ts';

/**
 * The project's page, in `site/`, built into the app's own output as `/about/`.
 *
 * A build of its own and not a route of the app: a second entry in the same
 * build would split the app's chunks another way, and the page needs its own
 * head, which `app.html` fixes for every route. This way the app's files come
 * out byte for byte as they did. The config is here, and not in `site/`, because
 * Vite and everything the page imports are installed here and only here.
 */
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/** Beside the page in a build is the app, with the compiler in it. The dev server has only the page. */
const appStatic: Plugin = {
	name: 'repath-app-static',
	configureServer(server) {
		server.middlewares.use((request, response, next) => {
			const { pathname } = new URL(request.url ?? '/', 'http://localhost');
			const file = path(`./static${pathname}`);
			if (pathname.startsWith('/about/') || !existsSync(file) || !statSync(file).isFile()) return next();
			if (file.endsWith('.js') || file.endsWith('.mjs')) response.setHeader('Content-Type', 'text/javascript');
			if (file.endsWith('.wasm')) response.setHeader('Content-Type', 'application/wasm');
			createReadStream(file).pipe(response);
		});
	}
};

/** The recorded session, written into the page from the recording. */
const session: Plugin = {
	name: 'repath-session',
	transformIndexHtml: (html) => html.replace('<!-- session -->', () => listed)
};

export default defineConfig({
	plugins: [appStatic, session],
	root: path('../site'),
	base: '/about/',
	// The favicon, the compiler and the rest of `static/` are the app's, already served at the root.
	publicDir: path('../site/public'),
	cacheDir: path('./node_modules/.vite-site'),
	resolve: {
		alias: {
			$lib: path('./src/lib'),
			$site: path('../site/src'),
			'$app/paths': path('../site/src/shims/paths.ts'),
			$fonts: path('./node_modules/@fontsource-variable')
		}
	},
	build: {
		outDir: path('./build/about'),
		emptyOutDir: true,
		assetsDir: 'assets',
		// Module workers, top-level await and `CompressionStream` are used anyway, so nothing older is served.
		target: 'es2022'
	},
	worker: { format: 'es' },
	server: { host: '127.0.0.1', port: 5212, strictPort: true, fs: { allow: [path('..')] } },
	preview: { host: '127.0.0.1' }
});
