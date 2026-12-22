/** The languages the interface is offered in, and how one is chosen. */

export interface LanguageInfo {
	/** BCP 47, and the name of its file in `locales/`. */
	tag: string;
	/** In the language itself. */
	name: string;
	/** In English, to be found by. */
	english: string;
	rtl?: true;
	/** Whether somebody who speaks it natively has read all of it. */
	reviewed?: true;
}

/**
 * Listed here is offered. A language is added when its file is nearly complete,
 * so that nobody is given a screen half in English.
 */
export const LANGUAGES: readonly LanguageInfo[] = [
	{ tag: 'en', name: 'English', english: 'English', reviewed: true },
	{ tag: 'es', name: 'Español', english: 'Spanish' },
	{ tag: 'pt-BR', name: 'Português (Brasil)', english: 'Brazilian Portuguese' },
	{ tag: 'fr', name: 'Français', english: 'French' },
	{ tag: 'de', name: 'Deutsch', english: 'German' },
	{ tag: 'ja', name: '日本語', english: 'Japanese' },
	{ tag: 'hi', name: 'हिन्दी', english: 'Hindi' },
	{ tag: 'ar', name: 'العربية', english: 'Arabic', rtl: true }
];

/** Longer, accented text made from the English, to find what is clipped and what is not translated. */
export const PSEUDO = 'en-XA';

export const languageInfo = (tag: string): LanguageInfo | undefined => LANGUAGES.find((language) => language.tag === tag);

/** Language and script: `zh-TW` is `zh-Hant`, `es-AR` is `es-Latn`. */
function likely(tag: string): { language: string; script: string } | null {
	try {
		const { language, script } = new Intl.Locale(tag).maximize();
		return { language, script: script ?? '' };
	} catch {
		return null;
	}
}

/**
 * The language offered that best fits what a browser asks for, taken in its
 * order. A region is no obstacle, since pt-PT is better served by pt-BR than by
 * English; a script is, since the two ways of writing Chinese are two files.
 */
export function chooseLanguage(asked: readonly string[], offered: readonly string[] = LANGUAGES.map((l) => l.tag)): string {
	for (const tag of asked) {
		const exact = offered.find((one) => one.toLowerCase() === tag.toLowerCase());
		if (exact) return exact;
		const want = likely(tag);
		if (!want) continue;
		const near = offered.find((one) => {
			const have = likely(one);
			return have?.language === want.language && have.script === want.script;
		});
		if (near) return near;
	}
	return 'en';
}
