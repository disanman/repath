/**
 * What this build is: the project's version and the commit it was made from.
 * Both are written in at build time (`define` in vite.config.ts). Under a
 * config that does not define them, such as the command line's or the page's,
 * they are empty rather than a reference error.
 */
export const build = {
	version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '',
	commit: typeof __APP_COMMIT__ === 'string' ? __APP_COMMIT__ : ''
};
