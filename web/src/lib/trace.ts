/**
 * A written record of what someone did to the editor.
 *
 * Reproducing a reported problem is the hard part of fixing one. A screenshot
 * shows the wreckage, a share link shows the circuit afterwards, and neither
 * shows the *route* someone took to get there — which for anything to do with
 * dragging is most of the story. Several bugs in this editor took far longer to
 * find than they should have, purely because the path in was being guessed at.
 *
 * So the editor keeps a log of the operations it performs, and it can be handed
 * over as text and replayed exactly.
 *
 * # Why text, and why this text
 *
 * One step per line, words separated by spaces:
 *
 * ```
 * example rc-lowpass
 * place led 300 230 90
 * move C1 60 0
 * param R1 resistance 330
 * run
 * ```
 *
 * It is deliberately not compressed into an opaque blob like a share link. A
 * trace is read by a person as often as it is replayed by the machine — pasted
 * into a bug report, skimmed to see what happened, edited down to the three
 * lines that still reproduce the problem. Every one of those is easy here and
 * impossible with base64.
 *
 * # Why operations rather than pointer events
 *
 * Raw input would be enormous, and it would replay differently on a different
 * window size or a different frame rate. What matters is what the gesture *did*:
 * a drag that ends where it ends produces the same result whatever path the
 * cursor took to get there, because a move is recomputed from its starting
 * snapshot on every frame rather than accumulated.
 *
 * # Naming things across a replay
 *
 * Ids are minted fresh on every run, so a trace cannot refer to them. Components
 * are named instead — names are unique and visible on screen. Wires have no
 * names, so they are referred to by where their ends were at the time. If a
 * replay cannot find what a step refers to, it says which step and stops, and
 * that divergence is itself worth knowing: it means the run has already departed
 * from the recording before the step everyone was looking at.
 */

import type { MirrorAxis, Point, Rotation } from './schematic/model';

/**
 * A wire, as a trace refers to it: the two ends it had at the time, and `#2`
 * for the second in the drawing that had the same two.
 */
export type WireRef = string;

export const wireRef = (points: ReadonlyArray<Point>): WireRef =>
	`${points[0].x},${points[0].y}-${points[points.length - 1].x},${points[points.length - 1].y}`;

/**
 * One end of a leg or a jumper, as a trace writes it: a hole on the first
 * board by its printed name (`c12`, `top+3`), on a later board after its
 * place among the boards (`2/c12`), a socket by its part and pin (`U1.D13`),
 * a point in the air as `x,y`, or `-` for a leg in nothing at all.
 */
export type EndToken = string;

/** A jumper, as a trace refers to it: its two ends, `top+3>c10`. */
export type JumperRef = string;

export type Step =
	| { op: 'example'; id: string }
	| { op: 'clear' }
	| { op: 'place'; kind: string; x: number; y: number; rotation: Rotation }
	| { op: 'wire'; points: Point[] }
	| { op: 'move'; parts: string[]; wires: WireRef[]; dx: number; dy: number }
	| { op: 'segment'; wire: WireRef; index: number; dx: number; dy: number }
	| { op: 'delete'; parts: string[]; wires: WireRef[]; jumpers?: JumperRef[] }
	| { op: 'copy'; parts: string[]; wires: WireRef[] }
	// What is on the clipboard, as JSON, when the drawing it was copied from is not in the trace.
	| { op: 'clipboard'; holds: string }
	// Clear of the original where no place is given.
	| { op: 'paste'; at?: Point }
	| { op: 'rotate'; parts: string[]; wires: WireRef[] }
	| { op: 'mirror'; axis: MirrorAxis; parts: string[]; wires: WireRef[] }
	| { op: 'param'; part: string; key: string; value: number | string }
	| { op: 'import'; source: string }
	| { op: 'unimport'; name: string }
	| { op: 'unblock'; name: string }
	| { op: 'rename'; part: string; to: string }
	| { op: 'group'; parts: string[]; name: string }
	| { op: 'ungroup'; parts: string[] }
	| { op: 'regroup'; part: string; name: string }
	| { op: 'box'; parts: string[]; name: string }
	| { op: 'unbox'; parts: string[] }
	| { op: 'reblock'; from: string; to: string }
	| { op: 'detach'; part: string }
	| { op: 'port'; block: string; from: string; to: string }
	| { op: 'portmove'; block: string; port: string; by: 'up' | 'down' }
	| { op: 'portside'; block: string; port: string; side: 'left' | 'right' }
	| { op: 'enter'; name: string }
	| { op: 'leave' }
	| { op: 'undo' }
	| { op: 'redo' }
	| { op: 'stop'; seconds: number }
	| { op: 'temperature'; celsius: number }
	| { op: 'logic'; family: string }
	| { op: 'sample'; seed: number }
	| { op: 'sweep'; count: number }
	| { op: 'analysis'; mode: string }
	| { op: 'run' }
	| { op: 'reset' }
	// A breadboard, written in hole names: see `EndToken`.
	| { op: 'breadboard' }
	// The board's schematic put in its place: see `App.openAsSchematic`.
	| { op: 'schematic' }
	| { op: 'add'; kind: string; ends: EndToken[]; rotation: Rotation }
	| { op: 'plug'; part: string; ends: EndToken[]; rotation: Rotation }
	| { op: 'jumper'; from: EndToken; to: EndToken; colour: string }
	| { op: 'rejumper'; jumper: JumperRef; from: EndToken; to: EndToken }
	| { op: 'colour'; jumper: JumperRef; colour: string }
	| { op: 'bends'; jumper: JumperRef; points: Point[] };

/**
 * How many steps are kept.
 *
 * Long enough to hold a session's worth of fiddling, short enough that the text
 * can be pasted into a message. The oldest go first — a problem is nearly always
 * reported right after it appears, so the recent end is the useful end.
 */
const LIMIT = 400;

/** Steps that set one value outright, so the next of the same kind replaces them. */
const SETTINGS = new Set<Step['op']>(['stop', 'temperature', 'sample']);

/** Steps that replace the whole drawing, so nothing before them is worth replaying. */
const FRESH = new Set<Step['op']>(['example', 'clear', 'breadboard']);

export class Trace {
	steps: Step[] = [];
	/** Cleared and restarted whenever the whole drawing is replaced. */
	private dropped = 0;

	record(step: Step): void {
		// Replacing the drawing makes everything before it irrelevant, and keeping
		// it would mean replaying a circuit that is about to be thrown away.
		if (FRESH.has(step.op)) {
			this.steps = [];
			this.dropped = 0;
		}
		// A setting turned again straight after it was turned is one turn, to
		// where it ended up: a replay only ever needs the last value. Every
		// notch of a wheel zooming the timebase was a line of its own, and a
		// second of scrolling pushed the steps that mattered off the end.
		const last = this.steps.at(-1);
		if (last && last.op === step.op && SETTINGS.has(step.op)) {
			this.steps[this.steps.length - 1] = step;
			return;
		}
		this.steps.push(step);
		if (this.steps.length > LIMIT) {
			this.steps.shift();
			this.dropped++;
		}
	}

	/**
	 * Carry on the last step rather than add one: a knob being turned is one
	 * turn, to where it stops. Recorded afresh when the last step is another.
	 */
	amend(step: Step): void {
		const last = this.steps.at(-1);
		if (last?.op === 'param' && step.op === 'param' && last.part === step.part && last.key === step.key) {
			this.steps[this.steps.length - 1] = step;
			return;
		}
		this.record(step);
	}

	/** Whether a step is still among those kept: a new drawing or the limit can have dropped it. */
	has(step: Step): boolean {
		return this.steps.includes(step);
	}

	get truncated(): number {
		return this.dropped;
	}

	toText(): string {
		const lines = this.steps.map(format);
		if (this.dropped > 0) {
			lines.unshift(`# ${this.dropped} earlier steps dropped; this is the tail`);
		}
		return lines.join('\n');
	}
}

/**
 * A part's name as one token.
 *
 * A name is whatever someone typed, spaces and commas included, and the format
 * splits on both: `rename R1 my part` replayed as a rename to `my`, and a part
 * called `a,b` read back as two. The characters that separate are written as
 * percent escapes — and the percent sign itself, and a lone `-`, which is how
 * an empty list is written — so a name without them is written as it stands
 * and an older trace still reads.
 */
const quote = (name: string): string =>
	name === '-'
		? '%2D'
		: name.replace(
				/[%\s,;]/g,
				(c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
			);

const unquote = (token: string): string =>
	token.replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

/**
 * A part's name inside an end, `U1.D13`, or a jumper, `top+3>U1.D13`: quoted
 * as a name is, and the dot, the arrow and a jumper's `#` too, which
 * separate there.
 */
export const endName = (name: string): string =>
	quote(name).replace(/[.>#]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** A name read back out of an end. */
export const readEndName = (token: string): string => unquote(token);

const list = (names: readonly string[]) => (names.length ? names.map(quote).join(',') : '-');
// A wire is referred to by its ends, `x,y-x,y`, so a comma cannot separate two
// of them: a list of wires joined with commas read back as a list of numbers,
// and every move or delete that carried a wire failed to replay.
const wireList = (refs: readonly WireRef[]) => (refs.length ? refs.join(';') : '-');

/**
 * A value onto one line.
 *
 * The format is one step per line, which held while every value was a number.
 * A pasted `.model` card is not: it arrives with continuation lines, and written
 * out as it stands each of those becomes a line the reader takes for a step of
 * its own — so the trace stops replaying at the point where someone chose a
 * part, which is rarely the uninteresting half of what they did.
 */
const flatten = (value: number | string): string =>
	typeof value === 'number'
		? String(value)
		: value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n');

const unflatten = (text: string): string =>
	text.replace(/\\(.)/g, (_, character) => (character === 'n' ? '\n' : character));

function format(step: Step): string {
	switch (step.op) {
		case 'example':
			return `example ${step.id}`;
		case 'clear':
			return 'clear';
		case 'place':
			return `place ${step.kind} ${step.x} ${step.y} ${step.rotation}`;
		case 'wire':
			return `wire ${step.points.map((p) => `${p.x},${p.y}`).join(' ')}`;
		case 'move':
			return `move ${list(step.parts)} ${wireList(step.wires)} ${step.dx} ${step.dy}`;
		case 'segment':
			return `segment ${step.wire} ${step.index} ${step.dx} ${step.dy}`;
		case 'delete':
			// Jumpers only when there are some, so a schematic's delete reads as it always did.
			return `delete ${list(step.parts)} ${wireList(step.wires)}${step.jumpers?.length ? ` ${step.jumpers.join(';')}` : ''}`;
		case 'copy':
			return `copy ${list(step.parts)} ${wireList(step.wires)}`;
		case 'clipboard':
			// White space only ever stands inside its strings, where JSON can escape it: a reader splits on it.
			return `clipboard ${step.holds.replace(/\s/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}`;
		case 'paste':
			return step.at ? `paste ${step.at.x} ${step.at.y}` : 'paste';
		case 'rotate':
			return `rotate ${list(step.parts)} ${wireList(step.wires)}`;
		case 'mirror':
			return `mirror ${step.axis} ${list(step.parts)} ${wireList(step.wires)}`;
		case 'param':
			return `param ${quote(step.part)} ${step.key} ${flatten(step.value)}`;
		case 'import':
			return `import ${flatten(step.source)}`;
		// Names may have spaces in them, so they go last.
		case 'unimport':
			return `unimport ${step.name}`;
		case 'unblock':
			return `unblock ${step.name}`;
		case 'rename':
			return `rename ${quote(step.part)} ${quote(step.to)}`;
		// A group's name goes last: it may have spaces in it.
		case 'group':
			return `group ${list(step.parts)} ${step.name}`;
		case 'ungroup':
			return `ungroup ${list(step.parts)}`;
		case 'regroup':
			return `regroup ${quote(step.part)} ${step.name}`;
		case 'box':
			return `box ${list(step.parts)} ${step.name}`;
		case 'unbox':
			return `unbox ${list(step.parts)}`;
		// Block names may have spaces in them, so the ones that take one put
		// it last; a rename has two, and separates them with an arrow.
		case 'reblock':
			return `reblock ${step.from} -> ${step.to}`;
		case 'detach':
			return `detach ${quote(step.part)}`;
		case 'port':
			return `port ${step.from} ${step.to} ${step.block}`;
		case 'portmove':
			return `portmove ${step.port} ${step.by} ${step.block}`;
		case 'portside':
			return `portside ${step.port} ${step.side} ${step.block}`;
		case 'enter':
			return `enter ${step.name}`;
		case 'leave':
			return 'leave';
		case 'undo':
			return 'undo';
		case 'redo':
			return 'redo';
		case 'stop':
			return `stop ${step.seconds}`;
		case 'temperature':
			return `temperature ${step.celsius}`;
		case 'logic':
			return `logic ${step.family}`;
		case 'sample':
			return `sample ${step.seed}`;
		case 'sweep':
			return `sweep ${step.count}`;
		case 'analysis':
			return `analysis ${step.mode}`;
		case 'run':
			return 'run';
		case 'reset':
			return 'reset';
		case 'breadboard':
			return 'breadboard';
		case 'schematic':
			return 'schematic';
		case 'add':
			return `add ${step.kind} ${step.ends.join(' ')}${turned(step.rotation)}`;
		case 'plug':
			return `plug ${quote(step.part)} ${step.ends.join(' ')}${turned(step.rotation)}`;
		case 'jumper':
			return `jumper ${step.from} ${step.to} ${step.colour}`;
		case 'rejumper':
			return `rejumper ${step.jumper} ${step.from} ${step.to}`;
		case 'colour':
			return `colour ${step.jumper} ${step.colour}`;
		case 'bends':
			return `bends ${step.jumper}${step.points.map((p) => ` ${p.x},${p.y}`).join('')}`;
	}
}

/** A rigid part's quarter turns, as the last word of its step; nothing for none. */
const turned = (rotation: Rotation) => (rotation ? ` r${rotation}` : '');

/** The ends of an `add` or `plug`, and the turn that may follow them. */
function ends(tokens: readonly string[]): { ends: EndToken[]; rotation: Rotation } {
	const last = tokens.at(-1);
	const turn = last && /^r(90|180|270)$/.exec(last);
	if (!turn) return { ends: [...tokens], rotation: 0 };
	return { ends: tokens.slice(0, -1), rotation: Number(turn[1]) as Rotation };
}

const names = (token: string) => (token === '-' ? [] : token.split(',').map(unquote));
const wireNames = (token: string) => (token === '-' ? [] : token.split(';'));
const number = (token: string) => {
	const value = Number(token);
	if (!Number.isFinite(value)) throw new Error(`expected a number, got "${token}"`);
	return value;
};

/** Read a trace back. Throws on a line it cannot make sense of, naming the line. */
export function parseTrace(text: string): Step[] {
	const steps: Step[] = [];
	const lines = text.split('\n');

	for (const [index, raw] of lines.entries()) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const [op, ...rest] = line.split(/\s+/);
		try {
			steps.push(read(op, rest));
		} catch (cause) {
			const why = cause instanceof Error ? cause.message : String(cause);
			throw new Error(`line ${index + 1} (${line}): ${why}`);
		}
	}
	return steps;
}

function read(op: string, rest: string[]): Step {
	switch (op) {
		case 'example':
			return { op, id: rest[0] };
		case 'clear':
			return { op };
		case 'place':
			return {
				op,
				kind: rest[0],
				x: number(rest[1]),
				y: number(rest[2]),
				rotation: number(rest[3]) as Rotation
			};
		case 'wire':
			return {
				op,
				points: rest.map((token) => {
					const [x, y] = token.split(',');
					return { x: number(x), y: number(y) };
				})
			};
		case 'move':
			return {
				op,
				parts: names(rest[0]),
				wires: wireNames(rest[1]),
				dx: number(rest[2]),
				dy: number(rest[3])
			};
		case 'segment':
			return { op, wire: rest[0], index: number(rest[1]), dx: number(rest[2]), dy: number(rest[3]) };
		case 'delete':
			return {
				op,
				parts: names(rest[0]),
				wires: wireNames(rest[1]),
				...(rest[2] ? { jumpers: rest[2].split(';') } : {})
			};
		case 'copy':
		case 'rotate':
			return { op, parts: names(rest[0]), wires: wireNames(rest[1]) };
		case 'clipboard':
			// As this writes it, whoever wrote it: only then is all its white space inside strings.
			return { op, holds: JSON.stringify(JSON.parse(rest.join(' '))) };
		case 'paste':
			return rest.length ? { op, at: { x: number(rest[0]), y: number(rest[1]) } } : { op };
		case 'mirror':
			return {
				op,
				axis: rest[0] === 'v' ? 'v' : 'h',
				parts: names(rest[1]),
				wires: wireNames(rest[2])
			};
		case 'param': {
			const value = rest.slice(2).join(' ');
			return {
				op,
				part: unquote(rest[0]),
				key: rest[1],
				value:
					Number.isFinite(Number(value)) && value !== '' ? Number(value) : unflatten(value)
			};
		}
		case 'import':
			return { op, source: unflatten(rest.join(' ')) };
		case 'unimport':
		case 'unblock':
			return { op, name: rest.join(' ') };
		case 'rename':
			return { op, part: unquote(rest[0]), to: unquote(rest[1]) };
		case 'group':
			return { op, parts: names(rest[0]), name: rest.slice(1).join(' ') };
		case 'ungroup':
			return { op, parts: names(rest[0]) };
		case 'regroup':
			return { op, part: unquote(rest[0]), name: rest.slice(1).join(' ') };
		case 'box':
			return { op, parts: names(rest[0]), name: rest.slice(1).join(' ') };
		case 'unbox':
			return { op, parts: names(rest[0]) };
		case 'reblock': {
			const arrow = rest.indexOf('->');
			return { op, from: rest.slice(0, arrow).join(' '), to: rest.slice(arrow + 1).join(' ') };
		}
		case 'detach':
			return { op, part: unquote(rest[0]) };
		case 'port':
			return { op, from: rest[0], to: rest[1], block: rest.slice(2).join(' ') };
		case 'portmove':
			return {
				op,
				port: rest[0],
				by: rest[1] === 'up' ? 'up' : 'down',
				block: rest.slice(2).join(' ')
			};
		case 'portside':
			return {
				op,
				port: rest[0],
				side: rest[1] === 'left' ? 'left' : 'right',
				block: rest.slice(2).join(' ')
			};
		case 'enter':
			return { op, name: rest.join(' ') };
		case 'leave':
			return { op };
		case 'undo':
		case 'redo':
			return { op };
		case 'stop':
			return { op, seconds: number(rest[0]) };
		case 'temperature':
			return { op, celsius: number(rest[0]) };
		case 'logic':
			return { op, family: rest[0] };
		case 'sample':
			return { op, seed: number(rest[0]) };
		case 'sweep':
			return { op, count: number(rest[0]) };
		case 'analysis':
			return { op, mode: rest[0] };
		case 'run':
		case 'reset':
		case 'breadboard':
		case 'schematic':
			return { op };
		case 'add':
			if (!rest[0]) throw new Error('expected a part type');
			return { op, kind: rest[0], ...ends(rest.slice(1)) };
		case 'plug':
			if (!rest[0]) throw new Error('expected a part name');
			return { op, part: unquote(rest[0]), ...ends(rest.slice(1)) };
		case 'jumper':
			if (rest.length !== 3) throw new Error('expected two ends and a colour');
			return { op, from: rest[0], to: rest[1], colour: rest[2] };
		case 'rejumper':
			if (rest.length !== 3) throw new Error('expected a jumper and two ends');
			return { op, jumper: rest[0], from: rest[1], to: rest[2] };
		case 'colour':
			if (rest.length !== 2) throw new Error('expected a jumper and a colour');
			return { op, jumper: rest[0], colour: rest[1] };
		case 'bends':
			return {
				op,
				jumper: rest[0],
				points: rest.slice(1).map((token) => {
					const [x, y] = token.split(',');
					return { x: number(x), y: number(y) };
				})
			};
		default:
			throw new Error(`no such operation "${op}"`);
	}
}
