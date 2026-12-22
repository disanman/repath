/**
 * Ranking things by how well they fit what somebody typed.
 *
 * Shared by the part finder and the command palette, so "cap" means the
 * same in both. Every word of the query has to land somewhere — "npn
 * transistor" is not every transistor — and each thing is ranked by how well
 * its words landed: typing the start of a name beats matching a word buried
 * in a description. Ties keep the order the things were given in, which is
 * the order people learnt them in.
 *
 * In another language a thing is found by its name there and by its English
 * one, whichever fits better: the datasheets are in English everywhere.
 */

import { currentLanguage, searchWords, tr } from '$lib/i18n';

/** All in English, as the tables have them. */
export interface SearchFields {
	/** The name, which is what matches best. */
	label: string;
	/** What fills the holes in the name, for one that has any. */
	values?: Readonly<Record<string, string>>;
	/** Another exact name: a part's kind, a chip's number. */
	id?: string;
	keywords?: readonly string[];
	/** Where it is filed: matching this narrows to a whole shelf. */
	group?: string;
	description?: string;
}

/**
 * Lower case, no accents: "Réglage" is found by "reglage". The points of Hebrew
 * and Arabic go too, since nobody types them. The vowel signs of Hindi stay: they
 * are letters.
 */
export function fold(text: string): string {
	return text
		.normalize('NFD')
		.replace(/[\u0300-\u036f\u0591-\u05c7\u064b-\u065f\u0670]/g, '')
		.toLowerCase();
}

/** Without spacing or dashes too: "Op-amp" and "opamp" are one word. */
const squash = (text: string) => fold(text).replace(/[\s\-_.]/g, '');

interface Indexed {
	label: string;
	labelWords: string[];
	squashedLabel: string;
	id: string;
	keywords: string[];
	group: string;
	description: string;
}

function build(fields: SearchFields): Indexed {
	const name = fields.values ? fields.label.replace(/\{(\w+)\}/g, (_, hole) => fields.values![hole]) : fields.label;
	const label = fold(name);
	return {
		label,
		labelWords: label.split(/[\s\-·:]+/).filter(Boolean),
		squashedLabel: squash(name),
		id: fold(fields.id ?? ''),
		keywords: (fields.keywords ?? []).map(fold),
		group: fold(fields.group ?? ''),
		description: fold(fields.description ?? '')
	};
}

/** The same thing as this language calls it. Keywords have no translation, only additions. */
const translated = (fields: SearchFields): SearchFields => ({
	...fields,
	label: tr(fields.label, fields.values),
	values: undefined,
	keywords: [...(fields.keywords ?? []), ...searchWords(fields.label)],
	group: fields.group && tr(fields.group),
	description: fields.description && tr(fields.description)
});

/** How well one word of the query fits one thing, or 0 when it does not. */
function scoreToken(item: Indexed, token: string): number {
	const squashed = token.replace(/[\s\-_.]/g, '');
	if (item.label === token || item.squashedLabel === squashed) return 100;
	if (item.id && item.id === token) return 90;
	if (item.label.startsWith(token) || item.squashedLabel.startsWith(squashed)) return 80;
	if (item.labelWords.some((word) => word.startsWith(token))) return 60;
	if (item.keywords.some((keyword) => keyword === token)) return 55;
	if (item.keywords.some((keyword) => keyword.startsWith(token))) return 40;
	if (item.label.includes(token) || (item.id && item.id.includes(token))) return 30;
	if (item.keywords.some((keyword) => keyword.includes(token))) return 20;
	if (item.group.startsWith(token)) return 15;
	if (item.description.includes(token)) return 10;
	return 0;
}

/**
 * The items that fit a query, best first; all of them, in order, for an empty one.
 *
 * `fields` is asked once per item and remembered, since a catalog only grows
 * and the query changes on every keystroke. Items are therefore expected to
 * be objects that are not mutated while being searched.
 */
export function search<T extends object>(
	items: readonly T[],
	query: string,
	fields: (item: T) => SearchFields
): T[] {
	const tokens = fold(query).split(/\s+/).filter(Boolean);
	if (tokens.length === 0) return [...items];

	const language = currentLanguage();
	if (language !== cachedFor) {
		cache = new WeakMap();
		cachedFor = language;
	}
	const scored: Array<{ item: T; score: number; order: number }> = [];
	items.forEach((item, order) => {
		let indexed = cache.get(item);
		if (!indexed) {
			const english = fields(item);
			indexed = language === 'en' ? [build(english)] : [build(translated(english)), build(english)];
			cache.set(item, indexed);
		}
		let score = 0;
		for (const token of tokens) {
			const fit = Math.max(...indexed.map((names) => scoreToken(names, token)));
			if (fit === 0) return;
			score += fit;
		}
		scored.push({ item, score, order });
	});
	return scored.sort((a, b) => b.score - a.score || a.order - b.order).map((s) => s.item);
}

let cache = new WeakMap<object, Indexed[]>();
let cachedFor = 'en';
