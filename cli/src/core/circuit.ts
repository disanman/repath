/**
 * Circuits as text in the app's own format, made from descriptions and read
 * back as them.
 *
 * Every function here takes text or a description and gives text or a
 * description. Nothing is remembered between calls.
 */

import { footprintOf } from '$lib/breadboard/footprints';
import { compileBreadboard, type Breadboard, type LegEnd } from '$lib/breadboard/lower';
import { findMistakes, unreplaced, type BoardMistake } from '$lib/breadboard/mistakes';
import { arrangeSchematic, generatedMismatch } from '$lib/breadboard/schematic';
import { parseDocument, serializeDocument, toDocument, type CircuitSettings, type RepathDocument } from '$lib/format';
import { openCircuit, readSettings, type OpenedCircuit, type RunSettings } from '$lib/open';
import { LOGIC_FAMILIES } from '$lib/schematic/logic';
import { chipOf, definitionFor, netNameOf, type Instance, type Schematic } from '$lib/schematic/model';
import { compileSchematic, NO_GROUND, noProgram, onlyPoint, type CompileResult } from '$lib/schematic/netlist';
import { pinKey, probePin, tidiedWires } from '$lib/schematic/nets';
import {
	isSymbol,
	presetOf,
	readParam,
	readQuantity,
	resolveType,
	settable,
	startingParams,
	writeParam,
	writeQuantity,
	type Params
} from './catalog';
import { choices, refuse, Refusal, type Fault } from './faults';
import { boardFaults, buildBoard, type BoardAsk } from './bench';
import { analysisOf, appAnalysis, type Description, type JumperSpec, type Patch, type RunSpec } from './language';
import { GROUND, nameFault, partId, unnamed, wire, type PartIntent, type Wired } from './wiring';

/** More parts than anyone draws, and few enough to lay out and check at once. */
export const PART_LIMIT = 500;

/** Something to look at in a circuit that was nevertheless written. */
export interface Check {
	/** An error keeps the circuit from running. A note is only to be known. */
	level: 'error' | 'warning' | 'note';
	message: string;
}

export interface Net {
	/** `GND`, its name, or one of its pins where it has none. */
	name: string;
	named: boolean;
	pins: string[];
	/** Its indices in the compiled circuit. 0 V can be several. */
	indices: number[];
}

/** A circuit as it was read, compiled and ready to be asked about. */
export interface Circuit {
	document: RepathDocument;
	opened: OpenedCircuit;
	settings: RunSettings;
	compiled: CompileResult;
	/** Of a breadboard: the net of each hole, and what looks wrong on it. */
	board?: { holeNet: ReadonlyMap<string, number>; mistakes: readonly BoardMistake[] };
	/** The parts, without the symbols a drawing adds. */
	parts: Instance[];
	nets: Net[];
	checks: Check[];
}

/** Read a document's text. Throws a `Refusal` when it is not a circuit this can open. */
export function readCircuit(text: string): Circuit {
	let document: RepathDocument;
	let opened: OpenedCircuit;
	let serial = 0;
	try {
		document = parseDocument(text);
		opened = openCircuit(document, () => `r${++serial}`);
	} catch (cause) {
		return refuse({ code: 'unreadable', message: (cause as Error).message });
	}
	const settings = readSettings(document.settings);
	const kelvin = settings.temperature + 273.15;
	const { schematic, breadboard } = opened;
	const board = breadboard && compileBreadboard(schematic, breadboard, kelvin, settings.sample, settings.logicFamily);
	const compiled = board?.compiled ?? compileSchematic(schematic, kelvin, settings.sample, settings.logicFamily);
	const mistakes = board && breadboard ? findMistakes(schematic, breadboard, board) : [];

	const parts = schematic.instances.filter((instance) => !isSymbol(instance.kind));
	const twice = parts.find((part, i) => parts.findIndex((other) => other.name === part.name) !== i);
	if (twice) {
		refuse({ code: 'duplicate_name', message: `Two parts are called ${twice.name}. Rename one in the app.` });
	}
	const nets = readNets(compiled, schematic, parts);
	const labels = schematic.instances.filter((instance) => instance.kind === 'label');
	return {
		document,
		opened,
		settings,
		compiled,
		...(board ? { board: { holeNet: board.holeNet, mistakes } } : {}),
		parts,
		nets,
		checks: [
			...compiled.errors.map((message): Check => ({
				level: 'error',
				message: message === NO_GROUND ? `Nothing is on ${GROUND}, which is 0 V. Put a pin on it.` : message
			})),
			...mistakes.map(({ message }): Check => ({ level: 'warning', message })),
			...unreplaced(compiled.warnings, mistakes).flatMap((message): Check[] => {
				// Said by the pin below: nobody here knows the label by its name.
				if (labels.some((label) => message === onlyPoint(label.name, netNameOf(label) ?? ''))) return [];
				const idle = parts.find((part) => message === noProgram(part.name));
				return [{ level: 'warning', message: idle ? `${idle.name} has no program, so it does nothing.` : message }];
			}),
			...lonely(nets.map((net) => ({ ...net, name: net.named ? net.name : null }))),
			// On a board the mistakes above say it, and by which strips.
			...(board ? [] : shorted(nets, parts))
		]
	};
}

/** Parts with both of their pins on one net: no current that means anything, or all there is. */
function shorted(nets: readonly Net[], parts: readonly Instance[]): Check[] {
	return parts.flatMap((part): Check[] => {
		const pins = definitionFor(part).pins.map((pin) => `${part.name}.${pin.name}`);
		const net = pins.length === 2 && nets.find((n) => pins.every((pin) => n.pins.includes(pin)));
		return net ? [{ level: 'warning', message: `${part.name} is shorted: both of its pins are on ${net.named ? net.name : 'one net'}.` }] : [];
	});
}

/** The nets by the names a description gives them. */
function readNets(compiled: CompileResult, schematic: Schematic, parts: readonly Instance[]): Net[] {
	const own = new Map(parts.map((part) => [part.id, part]));
	const symbols = new Set(schematic.instances.map((instance) => instance.id));
	const nets: Net[] = [];
	let ground: Net | null = null;
	for (const net of compiled.connectivity.nets) {
		const pins = net.pins.filter((ref) => own.has(ref.instance.id));
		if (pins.length === 0) continue;
		const written = pins.map((ref) => `${ref.instance.name}.${ref.pin.name}`);
		if (net.isGround) {
			if (ground) {
				ground.pins.push(...written);
				ground.indices.push(net.index);
			} else nets.push((ground = { name: GROUND, named: true, pins: written, indices: [net.index] }));
			continue;
		}
		const given = net.pins
			.filter((ref) => symbols.has(ref.instance.id))
			.map((ref) => netNameOf(ref.instance))
			.find((name): name is string => name !== null && usable(name, parts));
		// Where nobody named it, a pin of the Uno says more than one of a resistor.
		const onBoard = pins.find((ref) => chipOf(ref.instance.kind)?.board);
		// Of its pins that are one, the first is the one people know it by: 5V, and not IOREF.
		const same = onBoard && chipOf(onBoard.instance.kind)!.joined?.find((list) => list.includes(onBoard.pin.name));
		const pin = onBoard && `${onBoard.instance.name}.${same?.[0] ?? onBoard.pin.name}`;
		nets.push({
			name: given ?? pin ?? written[0],
			named: given !== undefined,
			pins: written,
			indices: [net.index]
		});
	}
	return nets;
}

/** Whether a name on a drawing can be said in a description, and not be taken for a part. */
const usable = (name: string, parts: readonly Instance[]) =>
	nameFault(name, '', 'net') === null && !parts.some((part) => part.name === name);

/** The net a name or a pin means. */
export const netCalled = (nets: readonly Net[], text: string): Net | undefined =>
	nets.find((net) => net.name === text) ??
	(text.toUpperCase() === GROUND ? nets.find((net) => net.name === GROUND) : undefined) ??
	nets.find((net) => net.pins.includes(text));

/** What to say to a part given where a signal goes, or null when it is not one. */
export function partAlone({ parts, nets }: Circuit, text: string, at: string): Fault | null {
	const part = parts.find(({ name }) => name === text.trim());
	if (!part || netCalled(nets, part.name)) return null;
	const pins = definitionFor(part).pins.map((pin) => `V(${part.name}.${pin.name})`);
	const current = pins.length === 2 ? [`I(${part.name})`] : [];
	return {
		code: 'unknown_signal',
		at,
		message: `${part.name} is a part, and not a signal. ${current.length > 0 ? `Its current is ${current[0]}. ` : ''}Its pins are signals.`,
		valid: [...current, ...pins].slice(0, 40)
	};
}

// -- out --------------------------------------------------------------------

/** A circuit in the words it could have been written in. */
export function describe(circuit: Circuit): Description {
	const { document, opened, parts, nets, settings } = circuit;
	const on = new Map<string, string>();
	for (const net of nets) {
		if (!net.named && net.pins.length < 2) continue;
		for (const pin of net.pins) if (pin !== net.name) on.set(pin, net.name);
	}
	const described: Description['parts'] = {};
	for (const part of parts) {
		const params = describeParams(part);
		const pins: Record<string, string> = {};
		const same = chipOf(part.kind)?.joined ?? [];
		for (const { name } of definitionFor(part).pins) {
			const net = on.get(`${part.name}.${name}`);
			// Of pins that are one conductor inside the part, the first says it for all.
			const said = same.some((list) => list.indexOf(name) > 0);
			if (net !== undefined && !said) pins[name] = net;
		}
		const holes = holesOf(circuit, part);
		described[part.name] = {
			type: part.kind,
			...(Object.keys(params).length > 0 ? { params } : {}),
			...(Object.keys(pins).length > 0 ? { pins } : {}),
			...(Object.keys(holes).length > 0 ? { holes } : {})
		};
	}
	return {
		view: opened.breadboard ? 'breadboard' : 'schematic',
		parts: described,
		...(opened.breadboard ? { jumpers: jumpersOf(circuit) } : {}),
		// Said even when empty: left out, it means the named nets.
		probes: probesOf(circuit).map(({ net }) => net),
		run: describeRun(opened.stopTime, parts, settings, document.settings)
	};
}

/** An end on a board as it is written here, or null for one in the air, which has no name. */
function endName({ opened, parts }: Circuit, end: LegEnd): string | null {
	if (!('on' in end)) return null;
	const boards = opened.breadboard!.boards;
	const board = boards.findIndex(({ id }) => id === end.on);
	// A second board is beyond the language, and its holes are at least told apart.
	if (board >= 0) return board === 0 ? end.hole : `board ${board + 1} ${end.hole}`;
	const holder = parts.find((part) => part.id === end.on);
	return holder ? `${holder.name}.${end.hole}` : null;
}

function holesOf(circuit: Circuit, part: Instance): Record<string, string> {
	const placement = circuit.opened.breadboard?.placements.find((p) => p.part === part.id);
	const named = Object.entries(placement?.legs ?? {}).map(([leg, end]) => [leg, endName(circuit, end)] as const);
	return Object.fromEntries(named.filter((entry): entry is readonly [string, string] => entry[1] !== null));
}

function jumpersOf(circuit: Circuit): JumperSpec[] {
	return circuit.opened.breadboard!.jumpers.flatMap(({ from, to, colour }) => {
		const ends = [endName(circuit, from), endName(circuit, to)];
		return ends[0] !== null && ends[1] !== null ? [{ from: ends[0], to: ends[1], colour }] : [];
	});
}

/** What was chosen, and always the first parameter, which is what the part is known by. */
function describeParams(part: Instance): Params {
	const base = startingParams(part.kind, part.params);
	const out: Params = {};
	settable(part.kind).forEach((param, index) => {
		const value = part.params[param.key];
		if (value === undefined || value === '' || (index > 0 && value === base[param.key])) return;
		out[param.key] = writeParam(part.kind, param, value);
	});
	return out;
}

/** What a source is set in, which is what a sweep of it goes along. */
const sweepUnit = (parts: ReadonlyArray<{ name: string; kind: string }>, source: string | undefined): 'V' | 'A' =>
	parts.find(({ name }) => name === source)?.kind === 'isource' ? 'A' : 'V';

function describeRun(stopTime: number, parts: readonly Instance[], settings: RunSettings, given: CircuitSettings): RunSpec {
	const base = readSettings();
	const out: RunSpec = { stop: writeQuantity(stopTime, 's') };
	if (settings.analysis !== base.analysis) out.analysis = analysisOf(settings.analysis);
	if (given.acStart !== undefined && settings.acStart !== base.acStart) out.ac_start = writeQuantity(settings.acStart, 'Hz');
	if (given.acStop !== undefined && settings.acStop !== base.acStop) out.ac_stop = writeQuantity(settings.acStop, 'Hz');
	if (settings.dcSource !== base.dcSource) out.dc_source = settings.dcSource;
	const unit = sweepUnit(parts, settings.dcSource);
	if (settings.dcStart !== base.dcStart) out.dc_start = writeQuantity(settings.dcStart, unit);
	if (settings.dcStop !== base.dcStop) out.dc_stop = writeQuantity(settings.dcStop, unit);
	if (settings.dcStep !== base.dcStep) out.dc_step = writeQuantity(settings.dcStep, unit);
	if (settings.temperature !== base.temperature) out.temperature = settings.temperature;
	if (settings.logicFamily !== base.logicFamily) out.logic_family = settings.logicFamily;
	if (settings.sample !== base.sample) out.sample = settings.sample;
	return out;
}

/** What is watched: the nets, each once, and the pin each is watched at. */
export function probesOf({ opened, compiled, nets }: Circuit): Array<{ net: string; pin: string }> {
	const { netOfPin, netOfPoint } = compiled.connectivity;
	const placed = opened.schematic.instances.filter((i) => i.kind === 'probe').map((i) => probePin(i.id, 'p'));
	const out: Array<{ net: string; pin: string }> = [];
	for (const handle of [...placed, ...opened.probes]) {
		const index = handle.startsWith('pin:') ? netOfPin.get(handle.slice(4)) : netOfPoint.get(handle);
		const net = index === undefined ? undefined : nets.find((n) => n.indices.includes(index));
		if (net && !out.some((probe) => probe.net === net.name)) out.push({ net: net.name, pin: net.pins[0] });
	}
	return out;
}

/** Of what was watched, what still can be: a net is followed by any pin it keeps, and not down to 0 V. */
function stillWatched(circuit: Circuit, wired: Wired | null): string[] {
	const live = new Set(wired?.nets.filter((net) => net.name !== GROUND).flatMap((net) => net.pins));
	return probesOf(circuit).flatMap(({ net, pin }) => {
		const others = circuit.nets.find((other) => other.name === net)!.pins;
		return [pin, ...others].filter((one) => live.has(one)).slice(0, 1);
	});
}

// -- in ---------------------------------------------------------------------

export interface Written {
	text: string;
	/** What the description says that the circuit then cannot show. */
	notes: Check[];
}

/** Make a circuit from a whole description. The same one always gives the same text. */
export function writeCircuit(description: Description): Written {
	const faults: Fault[] = [];
	const onBoard = description.view === 'breadboard';
	const holes: BoardAsk['holes'] = new Map(
		Object.entries(description.parts).flatMap(([name, { holes }]) => (holes && Object.keys(holes).length > 0 ? [[name, holes]] : []))
	);
	const parts: PartIntent[] = [];
	for (const [name, spec] of Object.entries(description.parts)) {
		const at = `parts.${name}`;
		const bad = nameFault(name, at, 'part');
		if (bad) faults.push(bad);
		const kind = resolveType(spec.type, `${at}.type`, faults);
		if (kind === null) continue;
		parts.push({ name, kind, params: startingParams(kind), pins: new Map() });
		applyParams(parts.at(-1)!, spec.params ?? {}, at, faults);
		applyPins(parts.at(-1)!, spec.pins ?? {}, at, faults);
		if (spec.holes && !onBoard) faults.push(boardOnly(`${at}.holes`));
	}
	if (description.jumpers && !onBoard) faults.push(boardOnly('jumpers'));
	const run = readRun(description.run ?? {}, parts, usualStop(parts), {}, faults);
	const wired = finish(parts, faults);
	const probes = readProbes(description.probes, wired, faults);
	if (faults.length > 0) throw new Refusal(faults);
	if (onBoard) {
		const breadboard = plug(wired!, { holes, jumpers: description.jumpers }, givenPins(parts));
		const text = serialize(flat(wired!), probes, run, breadboard);
		return { text, notes: [...lonely(wired!.nets), ...namesLost(wired!, readCircuit(text))] };
	}
	return { text: serialize(draw(wired!), probes, run), notes: [] };
}

const boardOnly = (at: string): Fault => ({
	code: 'not_on_schematic',
	at,
	message: 'A schematic has no holes and no jumpers. Set view to breadboard, or leave this out.'
});

/** The pins a request says something of: the ones it puts on a net, and the ones it puts them on. */
const saidPins = (parts: Iterable<readonly [name: string, pins: Iterable<readonly [string, string | null]>]>): Set<string> =>
	new Set([...parts].flatMap(([name, pins]) => [...pins].flatMap(([pin, on]) => (on === null ? [] : [`${name}.${pin}`, on]))));

const givenPins = (parts: readonly PartIntent[]) => saidPins(parts.map((part) => [part.name, part.pins] as const));

/** On a board a part has no place on the drawing: the app gives it one when it draws. */
const flat = (wired: Wired): Schematic => ({
	instances: wired.instances.map((instance) => ({ ...instance, x: 0, y: 0 })),
	wires: []
});

/** Lay a circuit out on a board, and hold the result to what was asked for. */
function plug(wired: Wired, ask: BoardAsk, given: ReadonlySet<string>): Breadboard {
	const faults: Fault[] = [];
	const zero = wired.nets.find((net) => net.name === GROUND);
	const holdsZero = (pin: string) => {
		const part = wired.instances.find((instance) => instance.name === pin.slice(0, pin.indexOf('.')))!;
		return chipOf(part.kind)?.board !== undefined || (part.kind === 'battery' && pin.endsWith('.minus'));
	};
	if (zero && !zero.pins.some(holdsZero)) {
		const battery = wired.instances.find((instance) => instance.kind === 'battery');
		faults.push({
			code: 'no_ground',
			at: battery ? `parts.${battery.name}.pins.minus` : 'parts',
			message: `On a breadboard, ${GROUND} is the GND of an Uno or the minus of a battery. ${battery ? `Put ${battery.name}.minus on ${GROUND}.` : 'Add one of them.'}`
		});
	}
	if (faults.length > 0) throw new Refusal(faults);
	const breadboard = buildBoard(wired, ask, faults);
	if (breadboard) faults.push(...boardFaults(wired, breadboard, given));
	if (faults.length > 0) {
		// With the jumpers given, a board that joins the wrong things is the request's to fix. Otherwise it is ours.
		if (breadboard && !ask.jumpers) throw new Error(`The board made is wrong. ${faults.map((fault) => fault.message).join(' ')}`);
		throw new Refusal(faults);
	}
	return breadboard!;
}

/**
 * Change part of a circuit. The patch is applied whole or not at all.
 *
 * Changing values moves nothing on the drawing. Changing what is joined draws
 * it again, which is refused on a drawing somebody laid out by hand until
 * `redraw` says that is wanted.
 */
export function editCircuit(circuit: Circuit, patch: Patch, { redraw = false }: { redraw?: boolean } = {}): Written {
	const faults: Fault[] = [];
	const { document, opened } = circuit;
	const before = intentsOf(circuit);
	const parts = before.map((part) => ({ ...part, params: { ...part.params }, pins: new Map(part.pins) }));

	for (const [name, change] of Object.entries(patch.parts ?? {})) {
		const at = `parts.${name}`;
		const index = parts.findIndex((part) => part.name === name);
		if (change === null) {
			if (index >= 0) parts.splice(index, 1);
			else {
				const known = before.map((part) => part.name);
				faults.push({ code: 'unknown_part', at, message: `There is no part ${name}.`, ...choices(name, known) });
			}
			continue;
		}
		let part = parts[index];
		if (!part) {
			const bad = nameFault(name, at, 'part');
			if (bad) faults.push(bad);
			if (change.type === undefined) {
				const near = choices(name, before.map((other) => other.name));
				faults.push({
					code: 'type_missing',
					at,
					message: `There is no part ${name}, and a new one needs a type.`,
					...(near.did_you_mean ? { did_you_mean: near.did_you_mean } : {})
				});
				continue;
			}
		}
		if (change.type !== undefined) {
			const kind = resolveType(change.type, `${at}.type`, faults);
			if (kind === null) continue;
			if (!part) parts.push((part = { name, kind, params: startingParams(kind), pins: new Map() }));
			else if (kind !== part.kind) {
				part.kind = kind;
				part.params = startingParams(kind);
			}
		}
		if (change.params === null) part.params = startingParams(part.kind);
		else applyParams(part, change.params ?? {}, at, faults);
		// Pins the part no longer has, as a gate given fewer inputs.
		const has = new Set(pinNames(part));
		for (const pin of part.pins.keys()) if (!has.has(pin)) part.pins.delete(pin);
		if (change.pins === null) part.pins.clear();
		else applyPins(part, change.pins ?? {}, at, faults);
		if (change.holes !== undefined && !opened.breadboard) faults.push(boardOnly(`${at}.holes`));
	}
	if (patch.jumpers !== undefined && !opened.breadboard) faults.push(boardOnly('jumpers'));

	const run = readRun(
		patch.run === null ? {} : (patch.run ?? {}),
		parts,
		patch.run === null || patch.run?.stop === null ? usualStop(parts) : opened.stopTime,
		patch.run === null ? {} : document.settings,
		faults
	);
	const wired = finish(parts, faults);
	const probes = readProbes(patch.probes === undefined ? stillWatched(circuit, wired) : (patch.probes ?? undefined), wired, faults);
	if (faults.length > 0) throw new Refusal(faults);

	const was = wire(before, []);
	const moves = patch.jumpers !== undefined || Object.values(patch.parts ?? {}).some((change) => change?.holes !== undefined);
	if (was && !moves && signature(was) === signature(wired!)) {
		return { text: inPlace(circuit, parts, patch.probes === undefined ? null : probes, run), notes: [] };
	}
	if (opened.breadboard) {
		const text = replug(circuit, opened.breadboard, wired!, parts, patch, probes, run);
		return { text, notes: [...lonely(wired!.nets), ...namesLost(wired!, readCircuit(text))] };
	}
	const drawing = opened.schematic;
	if (!redraw && !(was && shape(draw(was)) === shape(drawing))) {
		refuse({
			code: 'laid_out_by_hand',
			message:
				'Somebody arranged this drawing, and a change to its wiring draws it again. Nothing was changed. Set redraw to true to allow that.'
		});
	}
	const { blocks, subcircuits } = document.schematic;
	const drawn = { ...draw(wired!), ...(blocks ? { blocks } : {}), ...(subcircuits ? { subcircuits } : {}) };
	return { text: serialize(drawn, probes, run), notes: [] };
}

/** Change what is joined on a board, moving as little as that takes. */
function replug(
	circuit: Circuit,
	before: Breadboard,
	wired: Wired,
	parts: readonly PartIntent[],
	patch: Patch,
	probes: string[],
	run: Run
): string {
	if (before.boards.length !== 1) {
		refuse({ code: 'unsupported', message: 'This has more than one breadboard. Its values can be changed here, and its wiring in the app.' });
	}
	const names = new Map(circuit.parts.map((part) => [part.id, part.name]));
	const holes = new Map<string, Record<string, string>>();
	const lifted = new Set<string>();
	const changed = new Set<string>();
	for (const [name, change] of Object.entries(patch.parts ?? {})) {
		if (change?.pins !== undefined) changed.add(name);
		if (change?.holes === undefined) continue;
		// A leg given another hole moves alone, where the part bends that far. The part follows where it does not.
		const given = Object.entries(change.holes ?? {}).filter((entry): entry is [string, string] => entry[1] !== null);
		if (given.length > 0) holes.set(name, Object.fromEntries(given));
		else lifted.add(name);
	}
	const kept: Breadboard = {
		...before,
		placements: before.placements.filter((p) => !lifted.has(names.get(p.part) ?? '')),
		// Asked to choose them again, none of the old ones is kept.
		jumpers: patch.jumpers === null ? [] : before.jumpers
	};
	const breadboard = plug(
		wired,
		{ holes, jumpers: patch.jumpers ?? undefined, before: { breadboard: kept, names }, changed },
		// New jumpers make new nets, so only what is said along with them is held against them.
		patch.jumpers
			? saidPins(Object.entries(patch.parts ?? {}).map(([name, change]) => [name, Object.entries(change?.pins ?? {})] as const))
			: givenPins(parts)
	);
	return serialize(flat(wired), probes, run, breadboard);
}

/** The same drawing with other values in it. */
function inPlace(circuit: Circuit, parts: readonly PartIntent[], probes: string[] | null, run: Run): string {
	const { document, opened } = circuit;
	const params = new Map(parts.map((part) => [part.name, part.params]));
	// Opening keeps the order of the parts, so the two lists run together.
	const instances = document.schematic.instances.map((instance, i) => {
		const migrated = opened.schematic.instances[i];
		return { ...migrated, id: instance.id, params: params.get(migrated.name) ?? migrated.params };
	});
	const ids = new Map(instances.map((instance) => [partId(instance.name), instance.id]));
	const watched = probes?.map((probe) => {
		const [, id, pin] = /^pin:(.*):([^:]*)$/.exec(probe)!;
		return probePin(ids.get(id) ?? id, pin);
	});
	return serializeDocument({
		...document,
		schematic: { ...document.schematic, instances },
		stopTime: run.stopTime,
		settings: run.settings,
		probes: watched ?? document.probes
	});
}

/** The same document with other parameters in one part. */
export function withParams(circuit: Circuit, name: string, params: Params): string {
	const parts = intentsOf(circuit).map((part) => (part.name === name ? { ...part, params: { ...part.params, ...params } } : part));
	return inPlace(circuit, parts, null, { stopTime: circuit.opened.stopTime, settings: circuit.document.settings ?? {} });
}

/** The parts of a circuit that was read, as they would have been asked for. */
function intentsOf({ parts, nets }: Circuit): PartIntent[] {
	const byPin = new Map<string, string>();
	for (const net of nets) {
		if (!net.named && net.pins.length < 2) continue;
		for (const pin of net.pins) byPin.set(pin, net.named ? net.name : unnamed(net.name));
	}
	return parts.map((part) => {
		const intent: PartIntent = { name: part.name, kind: part.kind, params: { ...part.params }, pins: new Map() };
		for (const pin of pinNames(intent)) {
			const net = byPin.get(`${part.name}.${pin}`);
			if (net !== undefined) intent.pins.set(pin, net);
		}
		return intent;
	});
}

const pinNames = (part: PartIntent): string[] =>
	wire([{ ...part, pins: new Map() }], [])!.nets.flatMap((net) => net.pins.map((pin) => pin.slice(part.name.length + 1)));

function applyParams(part: PartIntent, given: Record<string, string | number | null>, at: string, faults: Fault[]): void {
	const read: Params = {};
	const reset: string[] = [];
	for (const [key, value] of Object.entries(given)) {
		const here = `${at}.params.${key}`;
		// Asked for a value it already has, so that a misspelt key is still told.
		const wanted = value ?? startingParams(part.kind)[key] ?? '';
		const got = readParam(part.kind, key, wanted, here, faults);
		if (got === null) continue;
		if (value === null) reset.push(key);
		else read[key] = got;
	}
	const chosen = { ...part.params, ...read };
	for (const key of reset) delete chosen[key];
	const base = startingParams(part.kind, chosen);
	// A choice that fills in others does so only when it is the one being made,
	// going back to the default included.
	const chooses = ['model', 'part'].some((key) => key in read || reset.includes(key));
	const preset = chooses ? presetOf(part.kind, { ...base, ...chosen }) : {};
	part.params = { ...part.params, ...preset, ...Object.fromEntries(reset.map((key) => [key, base[key]])), ...read };
	for (const key of reset) if (part.params[key] === undefined) delete part.params[key];
}

/** A pin of a part, and not a rail such as 3.3V. */
const PIN = /^\s*[A-Za-z]\w*\./;

function applyPins(part: PartIntent, given: Record<string, string | null>, at: string, faults: Fault[]): void {
	for (const [pin, target] of Object.entries(given)) {
		if (target?.startsWith(unnamed(''))) {
			faults.push(nameFault(target, `${at}.pins.${pin}`, 'net')!);
			continue;
		}
		part.pins.set(pin, target === null ? null : target.trim());
		// A supply names the net it is on, so one put on a net with a name takes that name.
		if (part.kind === 'supply' && target && !part.params.net && !PIN.test(target)) part.params.net = target.trim();
	}
}

/** Everything that can only be checked with all the parts in hand. */
function finish(parts: PartIntent[], faults: Fault[]): Wired | null {
	if (parts.length > PART_LIMIT) {
		faults.push({ code: 'too_large', at: 'parts', message: `A circuit has at most ${PART_LIMIT} parts here.` });
		return null;
	}
	const sources = parts.filter((part) => part.kind === 'vsource').map((part) => part.name);
	for (const part of parts) {
		for (const param of settable(part.kind)) {
			const named = String(part.params[param.key] ?? '');
			if (param.pick !== 'voltage-source' || named === '' || sources.includes(named)) continue;
			faults.push({
				code: 'unknown_part',
				at: `parts.${part.name}.params.${param.key}`,
				message: `${named} is not a voltage source of this circuit.`,
				...choices(named, sources)
			});
		}
	}
	return wire(parts, faults);
}

/** How long to run when nobody says: a few cycles of the slowest source, or a second of a program. */
function usualStop(parts: readonly PartIntent[]): number {
	const periods = parts
		.filter((part) => (part.kind === 'vsource' || part.kind === 'isource') && part.params.waveform !== 'dc')
		.map((part) => 5 / Number(part.params.frequency))
		.filter((time) => time > 0 && Number.isFinite(time));
	const programmed = parts.some((part) => 'firmware' in part.params);
	return Math.max(programmed ? 1 : 1e-3, ...periods);
}

interface Run {
	stopTime: number;
	settings: CircuitSettings;
}

function readRun(
	spec: { [K in keyof RunSpec]?: RunSpec[K] | null },
	parts: readonly PartIntent[],
	stopTime: number,
	settings: CircuitSettings,
	faults: Fault[]
): Run {
	const out: Run = { stopTime, settings: { ...settings } };
	const positive = (value: string | number, unit: string, at: string): number | null => {
		const read = readQuantity(value, unit, at, faults);
		if (read === null || read > 0) return read;
		faults.push({ code: 'out_of_range', at, message: 'It has to be above zero.' });
		return null;
	};
	const set = <K extends keyof CircuitSettings>(key: K, value: CircuitSettings[K] | null) => {
		if (value === null) delete out.settings[key];
		else out.settings[key] = value;
	};
	if (spec.stop !== undefined && spec.stop !== null) out.stopTime = positive(spec.stop, 's', 'run.stop') ?? stopTime;
	if (spec.analysis !== undefined) set('analysis', !spec.analysis || spec.analysis === 'transient' ? null : appAnalysis(spec.analysis));
	if (spec.ac_start !== undefined) set('acStart', spec.ac_start === null ? null : positive(spec.ac_start, 'Hz', 'run.ac_start'));
	if (spec.ac_stop !== undefined) set('acStop', spec.ac_stop === null ? null : positive(spec.ac_stop, 'Hz', 'run.ac_stop'));
	if (spec.dc_source !== undefined) {
		const names = parts.map(({ name }) => name);
		if (spec.dc_source !== null && !names.includes(spec.dc_source)) {
			faults.push({
				code: 'unknown_part',
				at: 'run.dc_source',
				message: `There is no part ${spec.dc_source}.`,
				...choices(spec.dc_source, names)
			});
		} else set('dcSource', spec.dc_source);
	}
	const unit = sweepUnit(parts, out.settings.dcSource);
	for (const [field, key] of [['dc_start', 'dcStart'], ['dc_stop', 'dcStop'], ['dc_step', 'dcStep']] as const) {
		const value = spec[field];
		if (value !== undefined) set(key, value === null ? null : readQuantity(value, unit, `run.${field}`, faults));
	}
	if (spec.temperature !== undefined) set('temperature', spec.temperature);
	if (spec.sample !== undefined) set('sample', spec.sample || null);
	if (spec.logic_family !== undefined) {
		const families = LOGIC_FAMILIES.map((family) => family.value);
		if (spec.logic_family !== null && !families.includes(spec.logic_family)) {
			faults.push({
				code: 'invalid_value',
				at: 'run.logic_family',
				message: `There is no logic family ${spec.logic_family}.`,
				...choices(spec.logic_family, families)
			});
		} else set('logicFamily', spec.logic_family);
	}
	return out;
}

/** What to watch, as handles on pins; the first named nets when nothing was asked for. */
function readProbes(given: string[] | undefined, wired: Wired | null, faults: Fault[]): string[] {
	if (!wired) return [];
	const handle = (pin: string) => probePin(partId(pin.slice(0, pin.indexOf('.'))), pin.slice(pin.indexOf('.') + 1));
	const watchable = wired.nets.filter((net) => net.name !== GROUND);
	if (!given) {
		const named = watchable.filter((net) => net.name !== null);
		// Where nothing has a name, what goes from one part to another.
		const between = watchable.filter((net) => new Set(net.pins.map((pin) => pin.slice(0, pin.indexOf('.')))).size > 1);
		return (named.length > 0 ? named : between).slice(0, 4).map((net) => handle(net.pins[0]));
	}
	const found: string[] = [];
	given.forEach((said, i) => {
		// As simulate takes it: V(out) is out.
		const text = /^\s*v\s*\(([^(),]*)\)\s*$/i.exec(said)?.[1].trim() ?? said;
		const net = watchable.find((n) => n.name === text || n.pins.includes(text));
		if (net) found.push(handle(net.pins[0]));
		else {
			const names = watchable.flatMap((n) => (n.name ? [n.name] : n.pins.length > 1 ? n.pins : []));
			faults.push({
				code: 'unknown_signal',
				at: `probes.${i}`,
				message: `There is no net or pin ${text} to watch.`,
				...choices(text, names)
			});
		}
	});
	return [...new Set(found)];
}

/** A name on one pin alone: an output to measure, or a slip when another name is nearly the same. */
function lonely(nets: ReadonlyArray<{ name: string | null; pins: readonly string[] }>): Check[] {
	const names = nets.flatMap(({ name }) => name ?? []);
	return nets
		.filter(({ name, pins }) => name !== null && name !== GROUND && pins.length === 1)
		.map(({ name, pins }) => {
			const near = choices(name!, names.filter((other) => other !== name)).did_you_mean;
			return {
				level: near ? 'warning' : 'note',
				message: `Only ${pins[0]} is on the net ${name}.${near ? ` Did you mean ${near}?` : ' It can be measured, and joins nothing.'}`
			};
		});
}

/** A board has nowhere to write the name of a net, so say what each one is called from now on. */
function namesLost(wired: Wired, { nets }: Circuit): Check[] {
	const renamed = wired.nets
		.filter((net) => net.name !== null && net.name !== GROUND && net.pins.length > 1)
		.map((net) => `${net.name} is now ${nets.find((other) => other.pins.includes(net.pins[0]))!.name}`);
	return renamed.length === 0 ? [] : [{ level: 'note', message: `A breadboard keeps no net names. ${renamed.slice(0, 12).join(', ')}.` }];
}

// -- drawing ----------------------------------------------------------------

/** Lay out a schematic. Deterministic, so a drawing can be known for one of these. */
function draw(wired: Wired): Schematic {
	const schematic: Schematic = { instances: wired.instances, wires: [] };
	const { connectivity, names } = wired;
	const net = (part: Instance, pin: string) => connectivity.netOfPin.get(pinKey(part.id, pin)) ?? -1;
	const supplies = new Set(
		wired.instances
			.filter(
				(part) =>
					part.kind === 'vsource' &&
					part.params.waveform === 'dc' &&
					connectivity.nets[net(part, 'minus')]?.isGround &&
					!connectivity.nets[net(part, 'plus')]?.isGround
			)
			.map((part) => part.id)
	);
	const drawn = arrangeSchematic(schematic, connectivity, { names, supplies });
	const wrong = generatedMismatch(schematic, drawn, connectivity);
	if (wrong) throw new Error(`The drawing does not match the description. ${wrong}`);

	// In the order they were given, so that reading them back gives it again.
	const order = new Map(wired.instances.map((part, i) => [part.id, i]));
	const instances = [...drawn.instances].sort(
		(a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) || 0
	);
	let serial = 0;
	const settled = instances.map((part) => (order.has(part.id) ? part : { ...part, id: `mark-${++serial}` }));
	serial = 0;
	return { instances: settled, wires: drawn.wires.map((w) => ({ ...w, id: `wire-${++serial}` })) };
}

const serialize = (schematic: Schematic, probes: string[], run: Run, breadboard?: Breadboard): string =>
	serializeDocument(
		toDocument({ schematic, probes, stopTime: run.stopTime, settings: run.settings, ...(breadboard ? { breadboard } : {}) })
	);

/** What is joined and by what names, whatever order it was said in. */
const signature = (wired: Wired): string =>
	JSON.stringify([
		wired.instances.map((part) => `${part.name}:${part.kind}`).sort(),
		wired.nets.map((net) => `${net.name ?? ''}=${[...net.pins].sort().join(' ')}`).sort()
	]);

/** Where everything on a drawing is, whatever its ids. */
function shape(schematic: Schematic): string {
	const places = schematic.instances.map((i) => [i.kind, i.x, i.y, i.rotation, i.mirrored === true, isSymbol(i.kind) ? (netNameOf(i) ?? '') : i.name].join());
	const wires = tidiedWires(schematic, () => '').map((w) => {
		const points = w.points.map((p) => `${p.x},${p.y}`);
		return points[0] < points[points.length - 1] ? points.join(' ') : points.reverse().join(' ');
	});
	return JSON.stringify([places.sort(), wires.sort()]);
}
