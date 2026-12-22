import type { Catalogue } from './index';

/**
 * A language nobody speaks, to test with: every text a third longer, accented
 * and in brackets. What is not in brackets is not translated, and a bracket
 * that is missing is clipped. Set `repath.language` to `en-XA` in this site's
 * local storage.
 */
const PLAIN = 'aceinosuyACEINOSUY';
const ACCENTED = 'áçéîñöšûýÁÇÉÎÑÖŠÛÝ';

function accent(message: string): string {
	const said = message.replace(/\{\w+\}|[a-zA-Z]/g, (part) => {
		const at = part.length === 1 ? PLAIN.indexOf(part) : -1;
		return at < 0 ? part : ACCENTED[at];
	});
	return `⟦${said}${'·'.repeat(Math.ceil(message.length / 3))}⟧`;
}

/** Answers for every text, since it has no file. */
export const PSEUDO_CATALOGUE: Catalogue = {
	messages: new Proxy<Record<string, string>>(
		{},
		{
			get: (_, key) => accent(String(key).replace(/^[a-z ]+\|/, '')),
			getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true, value: '' })
		}
	)
};
