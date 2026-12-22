import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { execFileSync } from 'node:child_process';
import { defineConfig } from 'vite';
import { version } from './package.json';

/** Served to this machine only. A dev server that others can reach has run their code before. */
const host = '127.0.0.1';

/**
 * The commit this build is made from, short. CI names it: a pull request's own
 * `GITHUB_SHA` is a merge commit nobody can look up, so the workflow passes the
 * branch's head as `BUILD_COMMIT`, and on a push to `main` that is `GITHUB_SHA`
 * itself, which is what production gets. Locally git answers. With neither, as
 * in a source archive, the build still works and says no commit.
 */
function commit(): string {
	const named = process.env.BUILD_COMMIT || process.env.GITHUB_SHA;
	if (named) return named.slice(0, 7);
	try {
		return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		return '';
	}
}

export default defineConfig({
	define: { __APP_VERSION__: JSON.stringify(version), __APP_COMMIT__: JSON.stringify(commit()) },
	server: { host },
	preview: { host },
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// repath is a fully static app: the simulation runs in the browser, so
			// there is no server to deploy and it can be hosted anywhere for free.
			adapter: adapter({ fallback: 'index.html' })
		})
	]
});
