// Turning an Arduino sketch into the C++ the compiler reads, as the Arduino IDE does.

// Match literals before comments so a comment marker inside a string stays a literal. A raw
// string or a comment left open runs to the end, in one match: not rescanned from each opener.
const commentsAndLiterals =
	/R"([^\s()\\]{0,16})\([\s\S]*?(?:\)\1"|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[\s\S]*?(?:\*\/|$)|\/\/(?:\\\r?\n|[^\r\n])*/g;

/** Spaces in place of everything but line breaks, so offsets and line numbers stay put. */
const blank = (text: string) => text.replace(/[^\r\n]/g, ' ');

/** Words a function's name cannot be, and words that make up a type rather than name one. */
const NOT_A_FUNCTION = new Set(['main', 'if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'decltype']);
const TYPE_WORDS = new Set('void bool char short int long float double signed unsigned'.split(' '));
const QUALIFIERS = new Set('const volatile static inline extern constexpr struct class union enum'.split(' '));

/** Every header the sketch names in an `#include`, in order. */
export function sketchIncludes(sketch: string): string[] {
	// Undo the preprocessor's own rewrites (line splices, trigraphs, digraphs) first, or an
	// #include spelled that way would be missed, and the library it needs left out.
	const normalized = sketch
		.replace(/\r\n?/g, '\n')
		.replace(/\?\?=/g, '#')
		.replace(/\?\?\//g, '\\')
		.replace(/%:/g, '#')
		.replace(/\\[^\S\n]*\n/g, '')
		.replace(commentsAndLiterals, (token) => (token.startsWith('/') ? ' ' : token));
	const names: string[] = [];
	for (const match of normalized.matchAll(/^[^\S\n]*#[^\S\n]*include\b([^\n]*)/gm)) {
		const name = match[1]
			.trim()
			.match(/^(?:<([^<>\n]+)>|"([^"\n]+)")/)
			?.slice(1)
			.find(Boolean);
		if (name) names.push(name);
	}
	return names;
}

interface Signature {
	name: string;
	start: number;
	/** Just past the closing parenthesis (and any `const` or `noexcept` after it). */
	end: number;
	/** Each parameter's type, without its name or default: how two declarations are matched. */
	types: string[];
	/** Where each default argument's `= value` stands, to take it off the definition. */
	defaults: Array<[number, number]>;
	/** The names the signature mentions besides its own: the types and constants it needs. */
	needs: string[];
}

/** A top-level declaration or definition, from its first character to its last. */
interface Item {
	start: number;
	end: number;
	/** Set when the item is a function definition, with its body. */
	definition?: Signature;
	/** Set when the item is a function declaration, a prototype the sketch wrote itself. */
	declaration?: Signature;
}

/**
 * The sketch as a C++ file: Arduino.h first, and a prototype for each top-level
 * function the sketch uses above its definition, because the Arduino IDE adds
 * them and sketches rely on calling a function defined below the caller.
 *
 * A prototype goes where the IDE puts it, just above the first function
 * definition, unless it has to go elsewhere: higher when a global initialiser
 * calls the function, and lower when its signature names a type or constant the
 * sketch declares further down (`struct C` after `setup()`, then `void draw(C)`),
 * though still above the first use. A function used only below its definition
 * needs none and gets none. A default argument moves to the prototype, since C++
 * takes it only once. `#line` keeps the compiler's line numbers those of the sketch.
 */
export function prepareArduinoSketch(sketch: string): string {
	const masked = sketch.replace(commentsAndLiterals, blank);
	// Comments blanked but literals kept, for copying a directive whose condition has one.
	const uncommented = sketch.replace(commentsAndLiterals, (token) => (token.startsWith('/') ? blank(token) : token));
	// A block comment that runs on from a directive's line continues the directive, as a backslash does.
	const runOn = [...sketch.matchAll(commentsAndLiterals)]
		.filter((m) => m[0].startsWith('/*') && m[0].includes('\n'))
		.map((m) => [m.index, m.index + m[0].length]);
	const inComment = (at: number) => runOn.some(([start, end]) => at >= start && at < end);
	const { code, blocks, branches } = preprocess(masked, uncommented, inComment);
	const items = topLevel(code, sketch);
	const macros = [...masked.matchAll(/^[^\S\n]*#[^\S\n]*define[^\S\n]+(\w+)((?:\\\r?\n|[^\n])*)/gm)];
	const undefined_ = new Set([...masked.matchAll(/^[^\S\n]*#[^\S\n]*undef[^\S\n]+(\w+)/gm)].map((m) => m[1]));
	const includes = [...masked.matchAll(/^[^\S\n]*#[^\S\n]*include\b/gm)].map((m) => m.index);
	/** Whether an `#include` starts in `[from, to)`: the first at or after `from`, by binary search. */
	const includesIn = (from: number, to: number) => {
		let low = 0;
		let high = includes.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (includes[middle] < from) low = middle + 1;
			else high = middle;
		}
		return low < includes.length && includes[low] < to;
	};

	/** The `#if` blocks a position is in, outermost first, each with the branch it is in. */
	const pathAt = (at: number) => {
		// The last run starting at or before `at`: `branches` is in order, so a binary search.
		let low = 0;
		let high = branches.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (branches[middle].at <= at) low = middle;
			else high = middle - 1;
		}
		return branches[low].path;
	};
	/** How many of the outermost blocks two paths share, in the same branch of each. */
	const shared = (a: Level[], b: Level[]) => {
		let k = 0;
		while (k < a.length && k < b.length && a[k].id === b[k].id && a[k].branch === b[k].branch) k++;
		return k;
	};
	/** Whether code at `a` is seen whenever code at `b` is: every block `a` is in, `b` is in too. */
	const visible = (a: Level[], b: Level[]) => shared(a, b) === a.length;
	/** Whether code at `a` and at `b` can be compiled together: not in two branches of one block. */
	const compatible = (a: Level[], b: Level[]) => {
		const k = shared(a, b);
		return k === a.length || k === b.length || a[k].id !== b[k].id;
	};
	/**
	 * The line an item starts on, or, seen from `path`, the start of the outermost `#if` block
	 * around it that `path` is not in; the item itself when its line starts with something else
	 * (the end of a comment, say), which may not be split.
	 */
	const above = (at: number, path: Level[] = []) => {
		const own = pathAt(at);
		const k = shared(own, path);
		const target = own.length > k ? blocks[own[k].id][0] : at;
		const start = lineStart(sketch, target);
		return /\S/.test(sketch.slice(start, target)) ? target : start;
	};
	/**
	 * The line after an item ends, or, seen from `path`, the end of the outermost `#if` block
	 * around it that `path` is not in; the item's own end when more code follows it on that line
	 * (`struct C {}; void setup() { draw(C{}); }`), which a use may be on.
	 */
	const below = (at: number, path: Level[] = []) => {
		const own = pathAt(at);
		const k = shared(own, path);
		if (own.length > k) return blocks[own[k].id][1];
		const next = nextLine(sketch, at);
		return /\S/.test(code.slice(at, next)) ? at : next;
	};

	const definitions = items.filter((item) => item.definition);
	if (definitions.length === 0) return header(1) + sketch;
	const first = above((definitions.find((item) => pathAt(item.start).length === 0) ?? definitions[0]).start);

	// For each function and declaration: the blocks it is in, the first place its prototype may go,
	// and whether a prototype for it may go outside its blocks at all.
	const makePlan = (fn: Signature) => {
		const path = pathAt(fn.start);
		const tested = new Set(path.flatMap((level) => level.directives).flatMap((line) => line.match(/[A-Za-z_]\w*/g) ?? []));
		// A copy of an `#if` means what it does only if its macros mean the same everywhere: none
		// undefined or defined twice. And only a directive with its condition is copied (one a
		// backslash or a comment carries on to the next line arrives joined from `preprocess`).
		const copyable =
			[...tested].every((name) => !undefined_.has(name) && macros.filter((m) => m[1] === name).length <= 1) &&
			path.every((level) => level.directives.every((line) => /^\s*#\s*(?:(?:if|ifdef|ifndef|elif)\s+\S|else\b)/.test(line)));
		// Not above where the sketch declares anything the signature names, in code or as a macro,
		// nor above a macro its `#if` tests. Searching for uses only below that also tells
		// overloads apart when one takes a type declared later.
		let from = 0;
		for (const name of tested) {
			const macro = macros.find((m) => m[1] === name && m.index < fn.start);
			if (macro) from = Math.max(from, below(macro.index + macro[0].length, path));
		}
		for (const name of fn.needs) {
			const declares = new RegExp(`\\b(?:struct|class|union|enum)\\s+${name}\\b|\\b${name}\\s*[=;,[{}]|\\(\\s*\\*\\s*${name}\\s*\\)`);
			const candidates = items.filter(
				(other) =>
					other.start < fn.start &&
					!other.definition &&
					compatible(pathAt(other.start), path) &&
					declares.test(code.slice(other.start, other.end))
			);
			// The first the function always sees; failing that, the first it may.
			const declaration = candidates.find((other) => visible(pathAt(other.start), path)) ?? candidates[0];
			if (declaration) from = Math.max(from, below(declaration.end, path));
			const macro = macros.find((m) => m[1] === name && m.index < fn.start && compatible(pathAt(m.index), path));
			if (macro) from = Math.max(from, below(macro.index + macro[0].length, path));
		}
		// A `#define` inside a function body would put the prototype in it: after the body instead.
		const within = items.find((item) => from > item.start && from < item.end);
		if (within) from = Math.max(from, below(within.end, path));
		return { fn, path, from, copyable };
	};
	type Plan = ReturnType<typeof makePlan>;
	const plans = definitions.map(({ definition }) => makePlan(definition!));
	const declarations = items.flatMap((item) => (item.declaration ? [makePlan(item.declaration)] : []));
	const planOf = new Map(plans.map((plan) => [plan.fn, plan]));
	/**
	 * The prototype of a function at `at`, in a copy of the blocks it is in that `at` is not; or
	 * null where that cannot be: `at` is in a block the function is not, the copy would not
	 * mean the same, or it would be read before an `#include` above the function, which may
	 * define what the copy tests or the signature names.
	 */
	const prototypeAt = (plan: Plan, at: number) => {
		const here = pathAt(at);
		if (!visible(here, plan.path)) return null;
		const outside = plan.path.slice(here.length);
		if (outside.length === 0) return prototype(sketch, plan.fn);
		if (!plan.copyable || includesIn(at, plan.fn.start)) return null;
		return guarded(prototype(sketch, plan.fn), outside);
	};
	/** Which function's prototype took each declaration the sketch writes itself, so no other takes it too. */
	const takenBy = new Map<Signature, Signature>();
	/**
	 * The function's prototype at `at`, after copies of the declarations the sketch writes of it
	 * itself between `at` and the definition when they hold default arguments: a default may be
	 * given in one and the rest in the definition (`int f(int a, int b = 2);` then
	 * `int f(int a = 1, int b) {…}`), and they must stay in that order. With the default arguments
	 * to take off where they were, and the declarations taken; null if the prototype cannot go
	 * there. When a declaration cannot go there, the prototype goes alone, as it always did.
	 */
	const prototypesAt = (plan: Plan, at: number) => {
		const alone = prototypeAt(plan, at);
		if (alone === null) return null;
		const single = { text: alone, blanks: plan.fn.defaults, taken: [] as Signature[] };
		const own = declarations.filter(
			(other) =>
				other.fn.name === plan.fn.name &&
				other.fn.types.join() === plan.fn.types.join() &&
				other.fn.start >= at &&
				other.fn.start < plan.fn.start &&
				compatible(other.path, plan.path) &&
				(takenBy.get(other.fn) ?? plan.fn) === plan.fn
		);
		if (!own.some((other) => other.fn.defaults.length > 0)) return single;
		const texts = own.map((other) => (other.from <= at ? prototypeAt(other, at) : null));
		if (texts.includes(null)) return single;
		return {
			text: [...texts, alone].join('\n'),
			blanks: [...own, plan].flatMap((other) => other.fn.defaults),
			taken: own.map((other) => other.fn)
		};
	};
	const place = (insertion: Insertion) => {
		for (const declaration of insertion.taken) takenBy.set(declaration, insertion.fn);
		return insertion;
	};

	/** The prototypes to add: where, in what order among others there, and for which function. */
	interface Insertion {
		at: number;
		order: number;
		fn: Signature;
		text: string;
		blanks: Array<[number, number]>;
		taken: Signature[];
	}
	const insertions: Insertion[] = [];
	for (const plan of plans) {
		const { fn, path, from } = plan;
		// The first use that can be compiled along with the function: not one in another branch.
		let use = -1;
		for (let after = from; (use = firstUse(code, fn.name, after, fn.start)) !== -1; after = use + 1) {
			if (compatible(pathAt(use), path)) break;
		}
		const user = items.find((other) => use >= other.start && use < other.end);
		// Just above the use's line, or the block around it the function is not in: inside any
		// block the two share, below an `#include` or a type that has.
		let anchor = use === -1 ? Infinity : above(user?.start ?? use, path);
		let usedAt = use === -1 ? Infinity : use;
		// A macro that calls it may be used anywhere below: as early as the first function.
		const caller = macros.find((m) => m.index < fn.start && new RegExp(`\\b${fn.name}\\b`).test(m[2]));
		// In a block, where the macro is used is anybody's guess: only a direct use counts there.
		if (caller && path.length === 0) {
			anchor = Math.min(anchor, first);
			usedAt = Math.min(usedAt, caller.index);
		}
		if (anchor === Infinity) continue;
		// The sketch's own declaration does instead, if the compiler sees it before the use
		// whenever it sees the function.
		const declared = items.some(
			(other) =>
				other.declaration?.name === fn.name &&
				other.declaration.types.join() === fn.types.join() &&
				other.start < usedAt &&
				visible(pathAt(other.start), path)
		);
		if (declared) continue;
		// Where the IDE puts it, above the first function, unless that is outside a block the use shares.
		let at = Math.max(from, pathAt(anchor).length > 0 ? anchor : Math.min(first, anchor));
		let placed = prototypesAt(plan, at);
		// If the early spot is rejected (for instance, an `#include` sits below it), try right above the use.
		if (placed === null) {
			const fallback = Math.max(from, anchor);
			if (fallback !== at) {
				at = fallback;
				placed = prototypesAt(plan, at);
			}
		}
		if (placed === null) continue;
		insertions.push(place({ at, order: insertions.length, fn, ...placed }));
	}
	// A default argument moves to the prototype, and a name in it is looked up there: a sketch
	// function it calls (`void tick(int v = initial())`) must be declared above that prototype.
	// One that is not gets its own prototype just before it, or has its own moved there; and so
	// on down a chain of them. Only when nothing by that name is declared there yet: which overload
	// a call means is the compiler's to say.
	const byName = new Map<string, Plan[]>();
	for (const plan of plans) byName.set(plan.fn.name, [...(byName.get(plan.fn.name) ?? []), plan]);
	// A worklist: each prototype placed or moved has its default arguments looked at again. A cycle,
	// which no order could satisfy anyway, stops at the cap.
	const work = [...insertions];
	for (let done = 0, cap = 8 * (definitions.length + 1); work.length > 0 && done < cap; done++) {
		const placed = work.shift()!;
		/** Whether something at `path` is declared wherever the prototype being looked at is. */
		const seenBy = (path: Level[]) => visible(path, planOf.get(placed.fn)!.path);
		// Each default argument moved, the definition's and those of declarations taken with it.
		for (const [start, end] of placed.blanks) {
			const named = new Set(code.slice(start, end).match(/[A-Za-z_]\w*/g));
			for (const name of named) {
				const overloads = byName.get(name);
				if (!overloads || name === placed.fn.name || firstUse(code, name, start, end) === -1) continue;
				const seen =
					declarations.some((plan) => plan.fn.name === name && plan.fn.start < placed.at && seenBy(plan.path)) ||
					overloads.some((plan) => plan.fn.start < placed.at && seenBy(plan.path)) ||
					insertions.some(
						(other) =>
							other.fn.name === name &&
							(other.at < placed.at || (other.at === placed.at && other.order < placed.order)) &&
							seenBy(planOf.get(other.fn)!.path)
					);
				if (seen) continue;
				// Only ones defined below: one above keeps its default arguments where its callers see them.
				for (const callee of overloads) {
					if (callee.fn.start < placed.at) continue;
					const texts = prototypesAt(callee, placed.at);
					if (texts === null) continue;
					const moving = { at: placed.at, order: placed.order - 0.5, ...texts };
					let own = insertions.find((other) => other.fn === callee.fn);
					if (own) Object.assign(own, moving);
					else {
						own = { ...moving, fn: callee.fn };
						insertions.push(own);
					}
					work.push(place(own));
				}
			}
		}
	}
	if (insertions.length === 0) return header(1) + sketch;

	let body = sketch;
	for (const [start, end] of insertions.flatMap((insertion) => insertion.blanks)) {
		body = body.slice(0, start) + blank(body.slice(start, end)) + body.slice(end);
	}
	insertions.sort((a, b) => a.at - b.at || a.order - b.order);
	let out = '#include <Arduino.h>\n';
	let at = 0;
	for (const { at: position, text } of insertions) {
		if (position > at) out += header(lineOf(body, at), false) + body.slice(at, position);
		// Mid-line, after code that may not be split: the line goes on below, its number kept.
		if (!out.endsWith('\n')) out += '\n';
		out += text + '\n';
		at = position;
	}
	return out + header(lineOf(body, at), false) + body.slice(at);
}

function header(line: number, include = true): string {
	return (include ? '#include <Arduino.h>\n' : '') + `#line ${line} "sketch.ino"\n`;
}

/** `text` inside a copy of the `#if` branches `levels`: `#ifdef A`, then `#else`, then text, `#endif`. */
function guarded(text: string, levels: Level[]): string {
	if (levels.length === 0) return text;
	const opens = levels
		.flatMap((level) => level.directives)
		.map((line) => line.replace(/[^\S\n]+$/gm, '').replace(/\n?$/, '\n'));
	return opens.join('') + text + '\n#endif'.repeat(levels.length);
}

/** One `#if` block a position is in: which block, which of its branches, and the directives up to that one. */
interface Level {
	id: number;
	branch: number;
	directives: string[];
}

/** A run of the sketch from `at` on, and the `#if` blocks it is in: see `preprocess`. */
interface Branch {
	at: number;
	path: Level[];
}

const lineOf = (text: string, at: number) => text.slice(0, at).split('\n').length;
const lineStart = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1;
const nextLine = (text: string, at: number) => {
	const end = text.indexOf('\n', at);
	return end === -1 ? text.length : end + 1;
};

/**
 * Blanks the preprocessor's lines (with their continuations) and the inside of
 * `#if 0` blocks, and lists every `#if … #endif` block, from its `#if` line to
 * the end of its `#endif` line: a function defined in one may not exist. Each
 * `branches` entry starts where an `#if`, `#elif`, `#else` or `#endif` line
 * ends, with the blocks the code from there is in, and their directives (from
 * `uncommented`) up to the branch it is in.
 */
function preprocess(
	masked: string,
	uncommented: string,
	inComment: (at: number) => boolean
): { code: string; blocks: Array<[number, number]>; branches: Branch[] } {
	let code = '';
	const blocks: Array<[number, number]> = [];
	const branches: Branch[] = [{ at: 0, path: [] }];
	/** For each open `#if`: whether its current branch is dead. */
	const open: boolean[] = [];
	/** For each open `#if`: the block and its branch so far. */
	const chain: Level[] = [];
	let continued = false;
	/** Whether a continued line goes on with an `#if`, `#elif` or `#else`. */
	let extending = false;
	/** Whether the line before ended inside a comment rather than with a backslash. */
	let commented = false;
	/** The block an `#endif` closed, while a backslash or a comment carries that line on. */
	let closing: number | null = null;
	for (const line of masked.match(/[^\n]*\n?/g)!) {
		const at = code.length;
		const text = uncommented.slice(at, at + line.length);
		const directive: RegExpExecArray | null = continued ? null : /^\s*#\s*(\w*)\s*(.*?)\s*$/.exec(line);
		const dead = open.includes(true);
		let changed = false;
		let opening = false;
		if (directive) {
			const [, word, rest] = directive;
			if (/^if(n?def)?$/.test(word)) {
				open.push(word === 'if' && rest === '0');
				chain.push({ id: blocks.length, branch: 0, directives: [text] });
				blocks.push([at, masked.length]);
				changed = opening = true;
			} else if (word === 'endif' && open.length > 0) {
				open.pop();
				closing = chain.pop()!.id;
				blocks[closing][1] = at + line.length;
				changed = true;
			} else if ((word === 'else' || word === 'elif') && open.length > 0) {
				// The branch after an `#if 0` is the live one; any other is taken as it stands.
				open[open.length - 1] = false;
				const level = chain[chain.length - 1];
				level.branch++;
				level.directives.push(text);
				changed = opening = true;
			}
		} else if (continued && closing !== null) {
			blocks[closing][1] = at + line.length;
		} else if (continued && extending) {
			const { directives } = chain[chain.length - 1];
			// Joined by a comment, the two lines are one: a copy has no backslash to keep them so.
			const last = directives[directives.length - 1];
			directives[directives.length - 1] = (commented ? last.replace(/\r?\n$/, ' ') : last) + text;
			changed = opening = true;
		}
		if (changed) {
			branches.push({ at: at + line.length, path: chain.map((level) => ({ ...level, directives: [...level.directives] })) });
		}
		code += directive || continued || dead ? blank(line) : line;
		const backslash = /\\\s*$/.test(line);
		const directed: boolean = directive !== null || continued;
		commented = directed && !backslash && line.endsWith('\n') && inComment(at + line.length - 1);
		continued = directed && (backslash || commented);
		extending = continued && opening;
		if (!continued) closing = null;
	}
	return { code, blocks, branches };
}

/** The top-level items of `code`, the sketch with comments, literals and directives blanked. */
function topLevel(code: string, sketch: string): Item[] {
	const items: Item[] = [];
	let depth = 0;
	let parens = 0;
	let start = -1;
	let definition: Signature | undefined;
	/** Whether the item's braces close it without a `;`: a function, a namespace, an `extern "C"` block. */
	let closes = false;
	for (let i = 0; i < code.length; i++) {
		const char = code[i];
		if (depth === 0 && start === -1 && /\S/.test(char)) start = i;
		if (char === '(' && depth === 0) parens++;
		else if (char === ')' && depth === 0) parens = Math.max(0, parens - 1);
		else if (char === '{') {
			if (depth === 0 && parens === 0 && start !== -1 && !closes) {
				// Any body after a parameter list ends at its brace, whether or not it gets a prototype
				// (`Foo::bar`, an operator, `ISR(…)`); a struct's or an initialiser's ends at its `;`.
				const head = code.slice(start, i);
				definition = signature(code, sketch, start, i) ?? undefined;
				closes =
					/\)\s*(?:const\s*)?(?:noexcept\s*)?$/.test(blankAttributes(head)) || /^\s*(namespace|extern)\b/.test(head);
			}
			depth++;
		} else if (char === '}' && depth > 0) {
			depth--;
			if (depth === 0 && closes) {
				items.push({ start, end: i + 1, definition });
				start = -1;
				definition = undefined;
				closes = false;
			}
		} else if (char === ';' && depth === 0 && parens === 0 && start !== -1) {
			const declaration = signature(code, sketch, start, i) ?? undefined;
			items.push({ start, end: i + 1, declaration });
			start = -1;
		}
	}
	return items;
}

/**
 * The function signature in `code[from, to)`, or null if that is anything else:
 * a variable, a type, a lambda, a member defined outside its class (`Foo::bar`),
 * an operator, `ISR(…)`, or `main`.
 */
function signature(code: string, sketch: string, from: number, to: number): Signature | null {
	const text = code.slice(from, to);
	const clean = blankAttributes(text);
	const close = clean.search(/\)\s*(?:const\s*)?(?:noexcept\s*)?$/);
	if (close === -1) return null;
	let open = close;
	for (let depth = 0; open >= 0; open--) {
		if (clean[open] === ')') depth++;
		else if (clean[open] === '(' && --depth === 0) break;
	}
	const head = /^([\w\s*&:<>,]*?)\b([A-Za-z_]\w*)\s*$/.exec(clean.slice(0, Math.max(open, 0)));
	if (open <= 0 || !head) return null;
	const [, returns, name] = head;
	if (
		!/\w/.test(returns) ||
		NOT_A_FUNCTION.has(name) ||
		/::\s*$/.test(returns) ||
		/^\s*(template|typedef|using|namespace|return)\b/.test(returns)
	) {
		return null;
	}

	const types: string[] = [];
	const defaults: Array<[number, number]> = [];
	const needs = new Set(words(returns));
	let depth = 0;
	/** Template arguments open in the type: `Buffer<int, 4>` is one parameter. */
	let angles = 0;
	let part = from + open + 1;
	let equals = -1;
	const last = from + close;
	for (let i = part; i <= last; i++) {
		const char = i === last ? ',' : code[i];
		if ('([{'.includes(char)) depth++;
		else if (')]}'.includes(char)) depth--;
		else if (char === '=' && depth === 0 && equals === -1 && code[i + 1] !== '=') equals = i;
		// Only before a default: after `=`, `<` can as well be a comparison.
		else if (char === '<' && depth === 0 && equals === -1) angles++;
		else if (char === '>' && depth === 0 && equals === -1 && angles > 0) angles--;
		else if (char === ',' && depth === 0 && (angles === 0 || i === last)) {
			const declarator = code.slice(part, equals === -1 ? i : equals).trim();
			if (equals !== -1) {
				defaults.push([equals, i]);
				words(code.slice(equals + 1, i)).forEach((word) => needs.add(word));
			}
			const type = parameterType(declarator);
			if (type === null) return null;
			if (type) types.push(type.replace(/\s+/g, ''));
			words(type).forEach((word) => needs.add(word));
			part = i + 1;
			equals = -1;
		}
	}
	// `String s("text");` is a variable: its literal was blanked out of `code`, leaving `()`.
	const inside = sketch.slice(from + open + 1, last).replace(commentsAndLiterals, (t) => (t.startsWith('/') ? '' : t));
	// `void tick(void)` is the C spelling of no parameters, not an argument.
	if (types.length === 0 && /\S/.test(inside) && !/^\s*void\s*$/.test(inside)) return null;
	needs.delete(name);
	// The prototype ends where the declarator does: `noexcept` after the `)` must stay with it.
	return { name, start: from, end: from + text.trimEnd().length, types, defaults, needs: [...needs] };
}

/**
 * A parameter's type with its name dropped (`const char *s` is `const char *`),
 * or null if this is not a parameter at all but an argument (`Servo s(9)`).
 * Empty for `void` or nothing.
 */
function parameterType(declarator: string): string | null {
	if (declarator === '' || declarator === 'void') return '';
	if (declarator === '...') return declarator;
	if (!/^[A-Za-z_]/.test(declarator)) return null;
	// A function pointer's name is inside its parentheses: `void (*callback)(int)`.
	const type = declarator.replace(/\(\s*\*\s*\w+\s*\)/, '(*)').replace(/\[[^\]]*\]/g, '*');
	const [, before, last] = /^(.*?)([A-Za-z_]\w*)$/s.exec(type) ?? [];
	// The last word is a name when a type comes before it: `int x`, `C c`, but not `unsigned long` or `const C`.
	const typed = before !== undefined && (before.match(/[A-Za-z_]\w*/g) ?? []).some((word) => !QUALIFIERS.has(word));
	return typed && !TYPE_WORDS.has(last) ? before.trim() : type;
}

/** The names in `text` that are not C++'s own words. */
function words(text: string): string[] {
	return (text.match(/[A-Za-z_]\w*/g) ?? []).filter((word) => !TYPE_WORDS.has(word) && !QUALIFIERS.has(word));
}

/**
 * Where `name` is first called or named as a value in `code[from, to)`: not as
 * a member (`lcd.draw()`), not where it is declared (`void draw()` inside a
 * struct), or -1.
 */
function firstUse(code: string, name: string, from: number, to: number): number {
	for (const match of code.slice(from, to).matchAll(new RegExp(`\\b${name}\\b`, 'g'))) {
		const at = from + match.index!;
		const before = code.slice(Math.max(0, at - 40), at).trimEnd();
		if (/(\.|->|::|~)$/.test(before)) continue;
		const word = /\w+$/.exec(before)?.[0];
		if (word && !/^(return|case|else|do)$/.test(word)) continue;
		return at;
	}
	return -1;
}

/** Blanks GCC `__attribute__((…))` annotations, keeping offsets intact. */
function blankAttributes(text: string): string {
	let out = '';
	let i = 0;
	for (const match of text.matchAll(/\b__attribute(?:__)?\s*\(\(/g)) {
		if (match.index! < i) continue;
		out += text.slice(i, match.index!);
		let end = match.index! + match[0].length;
		for (let depth = 2; end < text.length && depth > 0; end++) {
			if (text[end] === '(') depth++;
			else if (text[end] === ')') depth--;
		}
		out += blank(text.slice(match.index!, end));
		i = end;
	}
	return i === 0 ? text : out + text.slice(i);
}

/** The definition's signature as a declaration: its own text, less comments, on one line. */
function prototype(sketch: string, fn: Signature): string {
	return (
		sketch
			.slice(fn.start, fn.end)
			.replace(commentsAndLiterals, (token) => (token.startsWith('/') ? ' ' : token))
			.replace(/R"([^\s()\\]{0,16})\([\s\S]*?\)\1"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\s+/g, (token) =>
				/^\s/.test(token) ? ' ' : token
			)
			.trim() + ';'
	);
}
