/**
 * The words of the interface, in the reader's language.
 *
 * The English text is the key: `t('Place {part}', { part })`. A language is a
 * table from English to that language, so a text nobody has translated yet is
 * shown in English, and the code says what the screen says. See
 * docs/design/i18n.md.
 *
 * Plain TypeScript, with no runes and no DOM: the command line runs the modules
 * that call this, and always in English. What loads a language and redraws the
 * page is `locale.svelte.ts`.
 */

/** A translation that depends on a count, by CLDR category. */
export type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
export type Entry = string | Plural;
/** What a language file holds. */
export interface Catalogue {
	messages: Readonly<Record<string, Entry>>;
	/** More words a part or command is looked for by, under its English name. */
	search?: Readonly<Record<string, string>>;
}

/** The `{names}` in a message. */
export type Names<M extends string> = M extends `${string}{${infer Name}}${infer Rest}` ? Name | Names<Rest> : never;
/** Only a text written out where it is used, so that the checker can find it. */
type Written<M extends string> = string extends M ? never : M;
type Value = string | number;
type Values<M extends string, Given extends string = never> = [Exclude<Names<M>, Given>] extends [never]
	? []
	: [values: Record<Exclude<Names<M>, Given>, Value>];

interface Language {
	tag: string;
	catalogue: Catalogue;
	plural: Intl.PluralRules | null;
	/** Whether the script runs right to left, where a value has to be held apart from it. */
	rtl: boolean;
}

const ENGLISH: Language = { tag: 'en', catalogue: { messages: {} }, plural: null, rtl: false };
let language = ENGLISH;
/** Called on every lookup, so whatever shows a text is redrawn when the language changes. */
let track = () => {};

export function setLanguage(tag: string, catalogue: Catalogue, rtl: boolean): void {
	language = tag === 'en' ? ENGLISH : { tag, catalogue, plural: new Intl.PluralRules(tag), rtl };
}

export function onLookup(callback: () => void): void {
	track = callback;
}

export function currentLanguage(): string {
	track();
	return language.tag;
}

/** Its own key: `Object.prototype` has a "constructor" too. */
function find(key: string): Entry | undefined {
	track();
	return Object.hasOwn(language.catalogue.messages, key) ? language.catalogue.messages[key] : undefined;
}

function fill(message: string, values: Readonly<Record<string, Value>> | undefined): string {
	if (!values) return message;
	return message.replace(/\{(\w+)\}/g, (hole, name: string) => {
		const value = values[name];
		if (value === undefined) return hole;
		// Isolated, or "R1 → 5 V" is reordered by the right-to-left text around it.
		return language.rtl ? `\u2068${value}\u2069` : String(value);
	});
}

const text = (entry: Entry | undefined, key: string): string =>
	entry === undefined ? key : typeof entry === 'string' ? entry : entry.other;

/** A text of the interface: `t('Undo')`, `t('Place {part}', { part })`. */
export function t<const M extends string>(message: Written<M>, ...[values]: Values<M>): string {
	return fill(text(find(message), message), values);
}

/** One that depends on a count, which fills `{count}`: `tn(n, '{count} part', '{count} parts')`. */
export function tn<const One extends string, const Other extends string>(
	count: number,
	one: Written<One>,
	other: Written<Other>,
	...[values]: Values<One | Other, 'count'>
): string {
	const entry = find(other);
	const chosen =
		entry === undefined
			? count === 1
				? one
				: other
			: typeof entry === 'string'
				? entry
				: (entry[language.plural?.select(count) ?? 'other'] ?? entry.other);
	return fill(chosen, { count, ...(values as Record<string, Value> | undefined) });
}

/**
 * One whose English means two things: `tc('verb', 'Open')`. The context is part
 * of the key and is never shown.
 */
export function tc<const M extends string>(context: string, message: Written<M>, ...[values]: Values<M>): string {
	return fill(text(find(`${context}|${message}`), message), values);
}

/**
 * A text that comes from a table — a part's name, a command's label — which
 * stays in English in the table. The checker reads the tables themselves: they
 * are listed in `scripts/i18n.mjs`.
 */
export function tr(message: string, values?: Readonly<Record<string, Value>>): string {
	return fill(text(find(message), message), values);
}

/** A message in pieces, for one with markup in it: text, and the name of each hole. */
export function pieces(message: string): Array<{ text: string } | { name: string }> {
	return tr(message)
		.split(/(\{\w+\})/)
		.filter(Boolean)
		.map((part) => (/^\{\w+\}$/.test(part) ? { name: part.slice(1, -1) } : { text: part }));
}

/** The words a thing is also found by in this language, or none. */
export function searchWords(english: string): string[] {
	track();
	const words = language.catalogue.search;
	return words && Object.hasOwn(words, english) ? words[english].split(/\s*,\s*/) : [];
}
