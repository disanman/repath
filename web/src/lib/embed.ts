/**
 * A circuit in somebody else's page: the code that is pasted there, and what
 * the embedded page reads from its own address.
 *
 * What is documented in docs/embed.md is a promise. A page pasted today has to
 * work in five years, so an option is added and never taken away or changed.
 */

export interface EmbedOptions {
	/** Show the scope from the start. */
	scope: boolean;
	/** Start running once it is on screen, without being asked. */
	run: boolean;
}

/** The options in an embed's address. Anything not known is ignored. */
export function embedOptions(query: URLSearchParams): EmbedOptions {
	return { scope: query.get('scope') === '1', run: query.get('run') === '1' };
}

/** Tall enough for a small schematic and a scope under it. */
const HEIGHT = 420;

/** The address of a share link's circuit as an embed. */
export function embedUrl(link: string, options: Partial<EmbedOptions> = {}): string {
	const url = new URL(link);
	const { hash } = url;
	const embed = new URL('embed', url.origin + url.pathname);
	for (const key of ['scope', 'run'] as const) if (options[key]) embed.searchParams.set(key, '1');
	return embed.href + hash;
}

/** The iframe to paste for a share link's circuit. */
export function embedCode(link: string, options: Partial<EmbedOptions> = {}): string {
	const src = embedUrl(link, options).replaceAll('&', '&amp;').replaceAll('"', '&quot;');
	return `<iframe src="${src}" title="Circuit in repath" width="100%" height="${HEIGHT}" style="border:0" loading="lazy"></iframe>`;
}
