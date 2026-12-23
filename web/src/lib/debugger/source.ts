// What the debugger reads off the text of a sketch: where a function ends, where a
// name can be seen, and where a variable is given a value. The debug information
// says none of it. This is no C++ parser: it knows comments, strings and brackets.

export interface Assignment {
	/** The first and last line of the statement. */
	from: number;
	to: number;
	/** Whether something in the statement decides if the value is given. */
	conditional: boolean;
	/** The part of the variable it is given to, as `.x` or `[].y`; empty for all of it. */
	part: string;
}

export class Source {
	/** As written, for the listing. */
	readonly lines: string[];
	/** The same length, with what is in comments and quotes blanked. */
	private readonly code: string;
	private readonly starts: number[] = [0];

	constructor(readonly text: string) {
		this.lines = text.split(/\r\n|\r|\n/);
		this.code = blank(text.replace(/\r\n|\r/g, '\n'));
		for (let at = this.code.indexOf('\n'); at >= 0; at = this.code.indexOf('\n', at + 1)) this.starts.push(at + 1);
	}

	/** The line, from 1, that holds the character at `at`. */
	private lineAt(at: number): number {
		let [low, high] = [0, this.starts.length - 1];
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (this.starts[middle] <= at) low = middle;
			else high = middle - 1;
		}
		return low + 1;
	}

	/** The code on a line, less its comments. */
	private codeOn(line: number): string {
		return this.code.slice(this.starts[line - 1], this.starts[line]).trim();
	}

	/** Whether a loop starts or ends on a line. */
	loops(line: number): boolean {
		return /\b(?:for|while|do)\b/.test(this.codeOn(line));
	}

	/** Whether the block a line is in ends after it. */
	ends(line: number): boolean {
		let next = line + 1;
		while (next < this.starts.length && !this.codeOn(next)) next++;
		return this.codeOn(next).startsWith('}');
	}

	/** The nearest line above that `has` something and always runs before this one, or 0. */
	lineBefore(line: number, has: (line: number) => boolean): number {
		if (/^(?:case\b|default\b)/.test(this.codeOn(line))) return 0;
		for (let above = line - 1; above > 0; above--) {
			const code = this.codeOn(above);
			if (/\b(?:break|return|continue|goto)\b/.test(code)) return 0;
			if (has(above)) return above;
			if (code.includes('}')) return 0;
		}
		return 0;
	}

	/** The bracket that closes the one at `at`, or the end of the text. */
	private closing(at: number): number {
		const [open, close] = [this.code[at], { '(': ')', '{': '}', '[': ']' }[this.code[at]]];
		for (let depth = 0, k = at; k < this.code.length; k++) {
			if (this.code[k] === open) depth++;
			else if (this.code[k] === close && --depth === 0) return k;
		}
		return this.code.length;
	}

	/** The lines of the function declared on `line`, its heading and its closing brace among them. */
	functionLines(line: number): [from: number, to: number] {
		for (let k = this.starts[line - 1] ?? this.code.length; k < this.code.length; k++) {
			if (this.code[k] === '(') k = this.closing(k);
			else if (this.code[k] === '{') return [line, this.lineAt(this.closing(k))];
			else if (this.code[k] === ';') break;
		}
		return [line, line];
	}

	/** The lines on which the variable declared as `name` on `line` means that variable. */
	scope(name: string, line: number): [from: number, to: number] {
		const start = this.starts[line - 1] ?? 0;
		const end = this.starts[line] ?? this.code.length;
		const found = new RegExp(`\\b${escaped(name)}\\b`).exec(this.code.slice(start, end));
		const at = start + (found?.index ?? 0);
		// The innermost bracket still open there.
		const open: number[] = [];
		for (let k = 0; k < at; k++) {
			if ('({'.includes(this.code[k])) open.push(k);
			else if (')}'.includes(this.code[k])) open.pop();
		}
		const inner = open.at(-1);
		if (inner === undefined) return [line, this.lines.length];
		if (this.code[inner] === '{') return [line, this.lineAt(this.closing(inner))];
		// The heading of an `if` or a loop, or a function's parameters: as far as what follows goes.
		const word = /\b(?:if|for|while|switch)\s*$/.exec(this.code.slice(0, inner));
		return [line, this.lineAt(this.statementEnd(word ? word.index : this.closing(inner) + 1))];
	}

	/** Where the statement that begins at `at` ends, with all that its heading governs. */
	private statementEnd(at: number): number {
		while (/\s/.test(this.code[at] ?? '')) at++;
		if (this.code[at] === '{') return this.closing(at);
		const heading = /^(if|for|while|switch)\s*(?=\()/.exec(this.code.slice(at, at + 80));
		if (!heading) {
			const end = this.code.indexOf(';', at);
			return end < 0 ? this.code.length : end;
		}
		const end = this.statementEnd(this.closing(at + heading[0].length) + 1);
		const other = heading[1] === 'if' && /^\s*else\b/.exec(this.code.slice(end + 1));
		return other ? this.statementEnd(end + 1 + other[0].length) : end;
	}

	/** Every statement that gives a value to `name`, or to a part of it, outside its declaration. */
	assignments(name: string): Assignment[] {
		const id = escaped(name);
		const part = String.raw`((?:\s*(?:\[[^\]]*\]|\.\s*\w+))*)\s*`;
		const written = new RegExp(
			String.raw`(?<![\w.>])${id}\b${part}(?:(?:[-+*/%&|^]|<<|>>)?=(?!=)|\+\+|--)|(?:\+\+|--)\s*${id}\b${part}`,
			'g'
		);
		const found: Assignment[] = [];
		for (const match of this.code.matchAll(written)) {
			const from = Math.max(...[';', '{', '}'].map((c) => this.code.lastIndexOf(c, match.index - 1))) + 1;
			const semicolon = this.code.indexOf(';', match.index);
			const to = semicolon < 0 ? this.code.length : semicolon;
			const statement = this.code.slice(from, to);
			// `int name = 3;` declares it: a type comes first.
			const before = this.code.slice(from, match.index).replace(/^\s*(?:case\b[^:]*|\w+\s*):(?!:)/, '');
			if (/^\s*(?:[\w:<>]+[\s*&]+)+$/.test(before) && !/\b(?:else|return|do|case)\s*$/.test(before)) continue;
			found.push({
				from: this.lineAt(from + (statement.length - statement.trimStart().length)),
				to: this.lineAt(to),
				conditional: /\b(?:if|for|while|case)\b|\?|&&|\|\|/.test(statement),
				part: (match[1] ?? match[2] ?? '').replace(/\s/g, '').replace(/\[[^\]]*\]/g, '[]')
			});
		}
		return found;
	}

	/** Whether `name` is given to a function, which can take it by reference and change it, or to a reference. */
	passed(name: string): boolean {
		return new RegExp(`\\w\\s*\\((?:[^()]*,)?\\s*${escaped(name)}\\s*[,)]|&\\s*\\w+\\s*=\\s*${escaped(name)}\\b`).test(this.code);
	}

	/** Whether the address of `name` is taken: it can then change by way of a pointer. */
	pointedAt(name: string): boolean {
		return new RegExp(`(?<![\\w)\\]&\\s])\\s*&\\s*${escaped(name)}\\b`).test(this.code);
	}

	/** Variables declared outside every function, less the ones that never change. */
	globals(): { name: string; line: number }[] {
		const found: { name: string; line: number }[] = [];
		let start = 0;
		for (let k = 0; k < this.code.length; k++) {
			const c = this.code[k];
			if (c === '#' && this.code.slice(this.starts[this.lineAt(k) - 1], k).trim() === '') {
				// A directive, to the end of its line, and of the ones it goes on in.
				while (k < this.code.length && !(this.code[k] === '\n' && this.code[k - 1] !== '\\')) k++;
				start = k + 1;
			} else if (c === '(' || c === '[') k = this.closing(k);
			else if (c === '{') {
				const close = this.closing(k);
				// The body of a function or a type ends the statement; the values of an
				// array do not.
				if (!/=\s*$/.test(this.code.slice(start, k)) && !/^\s*;/.test(this.code.slice(close + 1))) start = close + 1;
				k = close;
			} else if (c === ';') {
				found.push(...this.declared(start, k));
				start = k + 1;
			}
		}
		return found;
	}

	private declared(from: number, to: number): { name: string; line: number }[] {
		const text = this.code.slice(from, to);
		if (/^\s*(?:const|constexpr|static\s+const|typedef|using|extern|struct\s+\w+\s*(?=\{)|class|enum|union|template|namespace)(?!\w)/.test(text)) {
			return [];
		}
		// Bracketed parts hold values and sizes, and commas that separate no names.
		let flat = '';
		for (let k = 0, depth = 0; k < text.length; k++) {
			if ('([{'.includes(text[k])) depth++;
			flat += depth ? ' ' : text[k];
			if (')]}'.includes(text[k])) depth--;
		}
		const [first, ...rest] = flat.split(',').map((part) => part.replace(/=[^]*$/, (value) => ' '.repeat(value.length)));
		const name = /^\s*(?:[\w:]+(?:<[^>]*>)?[\s*&]+)+(\w+)\s*$/.exec(first)?.[1];
		// `Servo motor(9)` and `int f(int)` look alike, and the compiler tells them apart.
		if (!name || /\w\s*\(/.test(text)) return [];
		const names = [name, ...rest.map((part) => /^[\s*&]*(\w+)\s*$/.exec(part)?.[1])];
		return names
			.filter((n): n is string => !!n)
			.map((n) => ({ name: n, line: this.lineAt(from + text.search(new RegExp(`\\b${n}\\b`))) }));
	}
}

const escaped = (name: string) => name.replace(/[^\w]/g, '\\$&');

/** The text with everything in a comment, a string or a character turned to spaces, line ends kept. */
function blank(text: string): string {
	return text.replace(/\/\/[^\n]*|\/\*[^]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?/g, (found) =>
		found.replace(/[^\n]/g, ' ')
	);
}
