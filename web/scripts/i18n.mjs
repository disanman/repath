/**
 * Reads every text of the interface out of the source, and holds the language
 * files to them.
 *
 *     npm run i18n                  what each language has, and what is wrong
 *     npm run i18n -- --todo es     the texts `es` does not have, as JSON, with where they are used
 *     npm run i18n -- --tidy        sort the files, and drop what the source no longer says
 *     npm run i18n -- --hard-coded  the texts that never pass through `t`
 *
 * It fails for a translation that is broken: a value missing from it or made
 * up, a plural without the forms its language has. It does not fail for one
 * that is not there. Whoever adds or rewords an English text is not asked to
 * know thirty languages: the text is shown in English until it is translated.
 */
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';
import ts from 'typescript';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(web, 'src');
const locales = join(source, 'lib', 'i18n', 'locales');

/**
 * Tables whose texts stay in English and are shown through `tr`: the file, and
 * which of its properties are read by a person. `beside` narrows it to objects
 * that have one of those properties too: an example and the parts in it all
 * have a name.
 */
const TABLES = {
	'lib/commands/commands.ts': { say: ['label', 'group', 'description'] },
	'lib/parts/library.ts': { say: ['label'] },
	'lib/parts/info.ts': { say: ['description'] },
	'lib/schematic/model.ts': { say: ['label'], beside: ['group', 'key', 'value'] },
	'lib/schematic/chips.ts': { say: ['label', 'description', 'caveat'] },
	'lib/schematic/chips-analog.ts': { say: ['label', 'description', 'caveat'] },
	'lib/schematic/chips-mcu.ts': { say: ['label', 'description', 'caveat'] },
	'lib/schematic/chips-memory.ts': { say: ['label', 'description', 'caveat'] },
	'lib/schematic/led.ts': { say: ['label'], beside: ['value'] },
	'lib/schematic/serial.ts': { say: ['label'] },
	'lib/schematic/symbols.ts': { say: ['description'], beside: ['value'] },
	'lib/examples.ts': { say: ['name', 'description'], beside: ['build'] }
};
/** Texts the source works out from the circuit, so that no table holds them. */
const COMPUTED = {
	'lib/examples.ts': ['Analog', 'Logic', 'Mixed signal'],
	'lib/breadboard/stored.ts': ['red', 'black', 'blue', 'green', 'yellow', 'orange', 'white']
};

/** Attributes and props a person reads or hears. */
const SAID = new Set(['title', 'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'placeholder', 'alt', 'label', 'prefix', 'text']);

const files = [];
(function walk(folder) {
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== 'wasm' && entry.name !== 'locales') walk(path);
		} else if (/\.(ts|svelte)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(path);
	}
})(source);
files.sort();

/** key -> { where: string[], one?: string } */
const texts = new Map();
const hardCoded = [];
const problems = [];

const holes = (text) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]));
/** A text with a word in it: not a unit, a symbol or a class name. */
const isProse = (text) => /\p{Ll}{2,}/u.test(text.replace(/\{\w+\}/g, ''));

function add(key, where, one) {
	const known = texts.get(key);
	if (known) known.where.push(where);
	else texts.set(key, { where: [where] });
	if (one !== undefined) texts.get(key).one = one;
}

const literal = (node) => (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null);

/** Every call of `t`, `tn` and `tc`, and every table property, in a piece of TypeScript. */
function readScript(code, path, firstLine) {
	const name = relative(source, path).replaceAll('\\', '/');
	const tree = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
	const at = (node) => `${name}:${firstLine + tree.getLineAndCharacterOfPosition(node.getStart()).line}`;
	const table = TABLES[name];

	/** The texts an expression can come out as: a literal, or either side of a choice. */
	const outcomes = (node) => {
		if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return outcomes(node.expression);
		if (ts.isConditionalExpression(node)) return [...outcomes(node.whenTrue), ...outcomes(node.whenFalse)];
		return [node];
	};

	for (const text of COMPUTED[name] ?? []) add(text, name);
	(function visit(node) {
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
			const call = node.expression.text;
			const words = node.arguments.map(literal);
			if ((call === 't' || call === 'later') && words[0] != null) add(words[0], at(node));
			if (call === 'tc' && words[0] != null && words[1] != null) add(`${words[0]}|${words[1]}`, at(node));
			if (call === 'tn' && words[1] != null && words[2] != null) add(words[2], at(node), words[1]);
		}
		const has = (name) => node.parent.properties.some((one) => one.name?.getText() === name);
		if (table && ts.isPropertyAssignment(node) && table.say.includes(node.name.getText()) && (!table.beside || table.beside.some(has))) {
			for (const value of outcomes(node.initializer)) {
				const text = literal(value);
				if (text) add(text, at(node));
				else if (ts.isTemplateExpression(value)) hardCoded.push({ where: at(node), text: value.getText() });
			}
		}
		ts.forEachChild(node, visit);
	})(tree);
}

/** A component: its scripts, the expressions of its markup, and the markup that is text. */
function readComponent(code, path) {
	const name = relative(source, path).replaceAll('\\', '/');
	const lineOf = (offset) => code.slice(0, offset).split('\n').length;
	const tree = parse(code, { modern: true });
	for (const script of [tree.module, tree.instance]) {
		if (script) readScript(code.slice(script.content.start, script.content.end), path, lineOf(script.content.start));
	}
	const bare = (text, offset) => {
		const said = text.replace(/\s+/g, ' ').trim();
		if (isProse(said)) hardCoded.push({ where: `${name}:${lineOf(offset)}`, text: said });
	};
	/** Literals an expression can come out as, for one that is shown as it is. */
	const shown = (node) => {
		if (!node) return;
		if (node.type === 'Literal' && typeof node.value === 'string') bare(node.value, node.start);
		else if (node.type === 'TemplateLiteral') bare(node.quasis.map((q) => q.value.cooked).join(' '), node.start);
		else if (node.type === 'ConditionalExpression') [node.consequent, node.alternate].forEach(shown);
		else if (node.type === 'LogicalExpression') [node.left, node.right].forEach(shown);
	};
	(function visit(node, inside) {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) return node.forEach((one) => visit(one, inside));
		if (node.type === 'Text' && inside !== 'attribute') bare(node.data, node.start);
		if (node.type === 'Component' && node.name === 'Message') {
			const attribute = node.attributes.find((one) => one.name === 'text');
			const value = attribute?.value;
			const part = Array.isArray(value) ? value[0] : value;
			const key = part?.type === 'Text' ? part.data : part?.expression?.value;
			if (typeof key === 'string') add(key, `${name}:${lineOf(node.start)}`);
			else problems.push(`${name}:${lineOf(node.start)}: the text of <Message> has to be written out`);
		}
		if (node.type === 'Attribute') {
			if (SAID.has(node.name) && Array.isArray(node.value) && !(inside === 'Message')) {
				for (const part of node.value) if (part.type === 'Text') bare(part.data, part.start);
			}
			if (SAID.has(node.name) && node.value?.type === 'ExpressionTag' && inside !== 'Message') shown(node.value.expression);
			return visit(node.value, 'attribute');
		}
		if (node.type === 'ExpressionTag') {
			if (inside !== 'attribute') shown(node.expression);
			return readScript(code.slice(node.expression.start, node.expression.end), path, lineOf(node.expression.start));
		}
		if (node.type === 'Script' || node.type === 'StyleSheet') return;
		// The expressions of a block, an attachment or a directive: `{#if t(…)}`, `onclick={…}`.
		for (const [key, value] of Object.entries(node)) {
			if (key === 'type' || key === 'metadata' || key === 'parent') continue;
			if (value?.type && typeof value.start === 'number' && /Expression|Literal|Identifier/.test(value.type) && key !== 'id') {
				readScript(code.slice(value.start, value.end), path, lineOf(value.start));
			} else if (value && typeof value === 'object') visit(value, node.type === 'Component' ? node.name : inside === 'attribute' ? inside : undefined);
		}
	})(tree.fragment, undefined);
}

for (const path of files) {
	const code = readFileSync(path, 'utf8');
	// The layer itself says only what joins a list.
	if (path.includes(join('lib', 'i18n')) && !path.endsWith('index.ts')) continue;
	if (path.endsWith('.svelte')) readComponent(code, path);
	else readScript(code, path, 1);
}

/** The forms a language has for whole numbers, which is all that is counted here. */
function forms(tag) {
	const rules = new Intl.PluralRules(tag);
	return new Set(Array.from({ length: 1001 }, (_, n) => rules.select(n)));
}

const report = [];
const args = process.argv.slice(2);
const catalogues = readdirSync(locales)
	.filter((name) => name.endsWith('.json'))
	.sort()
	.map((name) => {
		const tag = name.slice(0, -'.json'.length);
		const path = join(locales, name);
		return { tag, path, ...JSON.parse(readFileSync(path, 'utf8')) };
	});

for (const { tag, path, messages, search, ...rest } of catalogues) {
	const wrong = (key, what) => problems.push(`${tag}: ${JSON.stringify(key)}: ${what}`);
	if (rest['@language'] !== tag) wrong('@language', `has to be ${JSON.stringify(tag)}`);
	const needed = forms(tag);
	const stale = [];
	for (const [key, entry] of Object.entries(messages)) {
		const text = texts.get(key);
		if (!text) {
			stale.push(key);
			continue;
		}
		const said = typeof entry === 'string' ? [entry] : Object.values(entry);
		if (text.one !== undefined && typeof entry === 'string') {
			if (needed.size > 1) wrong(key, `needs a form for each of ${[...needed].join(', ')}`);
		} else if (text.one !== undefined) {
			for (const form of new Set([...needed, 'other'])) if (!entry[form]) wrong(key, `has no "${form}" form`);
			for (const form of Object.keys(entry)) if (form !== 'other' && !needed.has(form)) wrong(key, `has a "${form}" form, which ${tag} does not use`);
		} else if (typeof entry !== 'string') wrong(key, 'does not depend on a count');
		const wanted = holes(key.replace(/^[a-z ]+\|/, ''));
		for (const words of said) {
			if (!words.trim()) wrong(key, 'is empty');
			if (key.includes('|') && words.includes('|')) wrong(key, 'has the context in it: only what follows the bar is shown');
			const has = holes(words);
			for (const hole of wanted) if (!has.has(hole) && !(hole === 'count' && typeof entry !== 'string')) wrong(key, `lost {${hole}}`);
			for (const hole of has) if (!wanted.has(hole)) wrong(key, `has {${hole}}, which the English does not`);
		}
	}
	const missing = [...texts.keys()].filter((key) => !Object.hasOwn(messages, key));
	report.push({ tag, done: texts.size - missing.length, missing, stale });
	if (args.includes('--tidy')) {
		const sorted = (record) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
		const kept = Object.fromEntries(Object.entries(messages).filter(([key]) => texts.has(key)));
		const tidy = { ...rest, messages: sorted(kept), ...(search && { search: sorted(search) }) };
		writeFileSync(path, JSON.stringify(tidy, null, '\t') + '\n');
	}
}

const todo = args.indexOf('--todo');
if (todo >= 0) {
	const has = catalogues.find((one) => one.tag === args[todo + 1])?.messages ?? {};
	const left = [...texts].filter(([key]) => !Object.hasOwn(has, key));
	console.log(JSON.stringify(Object.fromEntries(left.map(([key, { where, one }]) => [key, one === undefined ? where[0] : { one, where: where[0] }])), null, '\t'));
	process.exit(0);
}
if (args.includes('--hard-coded')) {
	for (const { where, text } of hardCoded) console.log(`${where}\t${text}`);
	process.exit(0);
}

const lines = [`${texts.size} texts, and ${hardCoded.length} that never pass through \`t\` (\`npm run i18n -- --hard-coded\`)`];
for (const { tag, done, missing, stale } of report) {
	const percent = texts.size === 0 ? 100 : Math.floor((done / texts.size) * 100);
	lines.push(`${tag}: ${percent}%${missing.length ? `, ${missing.length} shown in English` : ''}${stale.length ? `, ${stale.length} no longer used` : ''}`);
}
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Languages\n\n${lines.map((line) => `- ${line}`).join('\n')}\n`);
for (const problem of problems) console.error(problem);
process.exit(problems.length > 0 ? 1 : 0);
