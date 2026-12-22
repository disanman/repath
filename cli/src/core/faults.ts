/**
 * What is wrong with a request, said so that whoever made it can fix it: the
 * place, the reason, and what would have been right.
 */

export interface Fault {
	/** Stable, for a program to branch on. The message may be reworded; this may not. */
	code: string;
	/** Where in the request: `parts.R1.pins.a`. */
	at?: string;
	message: string;
	/** The choices, when there are few enough to list. */
	valid?: string[];
	did_you_mean?: string;
}

/** A request refused, with every fault found in it. Nothing was changed. */
export class Refusal extends Error {
	constructor(readonly faults: Fault[]) {
		super(faults.map(sentence).join('\n'));
		this.name = 'Refusal';
	}
}

export const refuse = (fault: Fault): never => {
	throw new Refusal([fault]);
};

/** A fault as one line a person can read. */
export function sentence(fault: Fault): string {
	const hint = fault.did_you_mean
		? ` Did you mean ${fault.did_you_mean}?`
		: fault.valid?.length
			? ` Use one of: ${fault.valid.join(', ')}.`
			: '';
	return `${fault.at ? `${fault.at}: ` : ''}${fault.message}${hint}`;
}

/** More than this and a list helps nobody. */
const LISTED = 40;

/** The choices and the nearest of them, as the fields of a fault. */
export function choices(word: string, among: Iterable<string>): Pick<Fault, 'valid' | 'did_you_mean'> {
	const valid = [...new Set(among)];
	const near = nearest(word, valid);
	return {
		...(valid.length > 0 && valid.length <= LISTED ? { valid } : {}),
		...(near ? { did_you_mean: near } : {})
	};
}

const plain = (text: string) => text.toLowerCase().replace(/[\s_\-]/g, '');

/** The word meant by a misspelt one, or nothing when none is close. */
export function nearest(word: string, among: Iterable<string>): string | undefined {
	const target = plain(word);
	if (target === '') return undefined;
	// `c` for `collector`: said short, as long as it can only be the one.
	const begun = [...among].filter((candidate) => plain(candidate).startsWith(target));
	if (begun.length === 1) return begun[0];
	let best: string | undefined;
	// Of a name of a letter or two, every other is one edit away: that says nothing.
	let least = target.length < 3 ? 1 : Math.max(1, Math.floor(target.length / 3)) + 1;
	for (const candidate of among) {
		const other = plain(candidate);
		const away = other === target ? 0 : distance(target, other);
		if (away < least) {
			least = away;
			best = candidate;
		}
	}
	return best;
}

/** Edits between two words, a swap of neighbours counting as one. */
function distance(a: string, b: string): number {
	let before: number[] = [];
	let last = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		for (let j = 1; j <= b.length; j++) {
			row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				row[j] = Math.min(row[j], before[j - 2] + 1);
			}
		}
		[before, last] = [last, row];
	}
	return last[b.length];
}
