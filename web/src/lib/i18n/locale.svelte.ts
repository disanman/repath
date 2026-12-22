import { onLookup, setLanguage, type Catalogue } from './index';
import { chooseLanguage, languageInfo, PSEUDO } from './languages';

/** Each a chunk of its own, fetched when it is the one in use. */
const FILES = import.meta.glob<Catalogue>('./locales/*.json', { import: 'default' });
/** This device's choice. Not in a document or a link: it is the reader's, not the circuit's. */
const KEY = 'repath.language';

function stored(): string | null {
	try {
		return localStorage.getItem(KEY);
	} catch {
		return null;
	}
}

function store(tag: string): void {
	try {
		localStorage.setItem(KEY, tag);
	} catch {
		// It holds for this visit.
	}
}

async function read(tag: string): Promise<Catalogue> {
	if (tag === 'en') return { messages: {} };
	if (tag === PSEUDO) return (await import('./pseudo')).PSEUDO_CATALOGUE;
	return FILES[`./locales/${tag}.json`]();
}

class Locale {
	tag = $state('en');
	/** The last one asked for: two quick choices can arrive in the other order. */
	#asked = 'en';

	constructor() {
		onLookup(() => void this.tag);
	}

	/**
	 * Before the first render, so that the page is never shown in one language
	 * and then in another. A file that does not arrive leaves it in English.
	 */
	async start(): Promise<void> {
		const kept = stored();
		const tag = kept === PSEUDO || (kept && languageInfo(kept)) ? kept : chooseLanguage(navigator.languages);
		await this.#use(tag).catch((cause) => console.warn(`The ${tag} texts could not be loaded.`, cause));
	}

	/** Change it by hand, and keep the choice. */
	async choose(tag: string): Promise<void> {
		await this.#use(tag);
		store(tag);
	}

	async #use(tag: string): Promise<void> {
		this.#asked = tag;
		const catalogue = await read(tag);
		if (this.#asked !== tag) return;
		const rtl = languageInfo(tag)?.rtl ?? false;
		setLanguage(tag, catalogue, rtl);
		document.documentElement.lang = tag;
		document.documentElement.dir = rtl ? 'rtl' : 'ltr';
		this.tag = tag;
	}
}

export const locale = new Locale();
