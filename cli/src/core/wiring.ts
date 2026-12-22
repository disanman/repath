/**
 * From what each pin is said to be on, to which pins are joined.
 *
 * A pin says one thing: a net, or another pin. So a pin cannot be put on two
 * nets by mistake, and the only ways two names can meet are the joints inside a
 * part, which are found here and refused.
 */

import { nameRefusal } from '$lib/entry';
import { buildConnectivity, pinKey, type Connectivity } from '$lib/schematic/nets';
import {
	chipOf,
	defaultParams,
	definitionFor,
	isGroundName,
	netNameOf,
	pinPosition,
	type Instance,
	type Point,
	type Schematic
} from '$lib/schematic/model';
import { choices, nearest, type Fault } from './faults';
import { quoted, type Params } from './catalog';

export const GROUND = 'GND';

/** A net nobody named, carried from a circuit that was read: no request can write this. */
const UNNAMED = '\u0000';
export const unnamed = (key: string) => `${UNNAMED}${key}`;
const isUnnamed = (net: string) => net.startsWith(UNNAMED);

/** A part as it is meant: checked parameters, and what each pin is on. */
export interface PartIntent {
	name: string;
	kind: string;
	params: Params;
	/** Pin to net name, pin reference, or null for open. */
	pins: Map<string, string | null>;
}

export interface JoinedNet {
	/** The name it was given, `GND` for 0 V, or null. */
	name: string | null;
	pins: string[];
}

export interface Wired {
	instances: Instance[];
	nets: JoinedNet[];
	connectivity: Connectivity;
	/** Net index in `connectivity` to its given name. */
	names: Map<number, string>;
}

export const partId = (name: string) => `part-${name}`;

/** `3.3V` is a rail's name and no pin's, for all its dot. */
export const isVoltage = (name: string) => /^[+-]?\d+\.\d+V$/i.test(name);

/** Long enough for any name worth reading, short enough for a list of them. */
const NAME_LIMIT = 24;

export function nameFault(name: string, at: string, what: 'part' | 'net'): Fault | null {
	const refused =
		name.trim() === ''
			? `A ${what} needs a name.`
			: name.length > NAME_LIMIT
				? `A name is at most ${NAME_LIMIT} characters.`
				: /[\u0000-\u001f\u007f]/.test(name)
					? 'A name cannot have control characters in it.'
					: what === 'net' && isVoltage(name)
						? null
						: nameRefusal(name);
	return refused ? { code: 'bad_name', at, message: refused } : null;
}

/** Join the pins as the parts say. Faults are added to `faults`; null when there are any here. */
export function wire(parts: readonly PartIntent[], faults: Fault[]): Wired | null {
	const before = faults.length;
	const byName = new Map(parts.map((part) => [part.name, part]));
	const instances = parts.map(
		(part, index): Instance => ({
			id: partId(part.name),
			kind: part.kind,
			name: part.name,
			// Apart from each other, so that no two pins touch by accident.
			x: index * 1e5,
			y: 0,
			rotation: 0,
			params: part.params
		})
	);
	const pinsOf = new Map(instances.map((instance) => [instance.name, definitionFor(instance).pins.map((p) => p.name)]));

	const parent = new Map<string, string>();
	const find = (key: string): string => {
		const up = parent.get(key);
		if (up === undefined) {
			parent.set(key, key);
			return key;
		}
		if (up === key) return key;
		const root = find(up);
		parent.set(key, root);
		return root;
	};
	const union = (a: string, b: string) => parent.set(find(a), find(b));
	const pinNode = (part: string, pin: string) => `p${part}.${pin}`;
	const netNode = (net: string) => `n${net}`;

	// What is joined inside a part, whatever is said outside.
	for (const instance of instances) {
		for (const list of chipOf(instance.kind)?.joined ?? []) {
			for (const pin of list) union(pinNode(instance.name, pin), pinNode(instance.name, list[0]));
		}
		for (const pin of definitionFor(instance).pins) {
			if (pin.reference) union(pinNode(instance.name, pin.name), netNode(GROUND));
		}
		// A supply is the rail of its name.
		const rail = netNameOf(instance);
		if (rail !== null) union(pinNode(instance.name, definitionFor(instance).pins[0].name), netNode(rail));
	}

	/** Every net name, where it was first written. */
	const written = new Map<string, string>();
	for (const part of parts) {
		const own = pinsOf.get(part.name)!;
		for (const [pin, target] of part.pins) {
			const at = `parts.${part.name}.pins.${pin}`;
			if (!own.includes(pin)) {
				faults.push({
					code: 'unknown_pin',
					at,
					message: `${part.name} (${part.kind}) has no pin ${quoted(pin)}.`,
					...choices(pin, own)
				});
				continue;
			}
			if (target === null) continue;
			if (isUnnamed(target)) {
				union(pinNode(part.name, pin), netNode(target));
				continue;
			}
			const dot = target.indexOf('.');
			if (dot >= 0 && !isVoltage(target)) {
				const [otherName, otherPin] = [target.slice(0, dot), target.slice(dot + 1)];
				const others = pinsOf.get(otherName);
				if (!others) {
					faults.push({
						code: 'unknown_part',
						at,
						message: `There is no part ${quoted(otherName)}.`,
						...choices(otherName, byName.keys())
					});
				} else if (!others.includes(otherPin)) {
					const near = nearest(otherPin, others);
					faults.push({
						code: 'unknown_pin',
						at,
						message: `${otherName} (${byName.get(otherName)!.kind}) has no pin ${quoted(otherPin)}.`,
						valid: others.map((name) => `${otherName}.${name}`).slice(0, 40),
						...(near ? { did_you_mean: `${otherName}.${near}` } : {})
					});
				} else if (otherName === part.name && otherPin === pin) {
					faults.push({ code: 'self_reference', at, message: `${target} is this same pin. Name a net or another pin.` });
				} else union(pinNode(part.name, pin), pinNode(otherName, otherPin));
				continue;
			}
			if (byName.has(target)) {
				const others = pinsOf.get(target)!;
				faults.push({
					code: 'pin_missing',
					at,
					message: `${target} is a part. Say which of its pins.`,
					valid: others.map((name) => `${target}.${name}`).slice(0, 40)
				});
				continue;
			}
			const bad = nameFault(target, at, 'net');
			if (bad) {
				faults.push(bad);
				continue;
			}
			const net = isGroundName(target) ? GROUND : target;
			if (!written.has(net)) written.set(net, at);
			union(pinNode(part.name, pin), netNode(net));
		}
	}
	if (faults.length > before) return null;

	// Two names on one net: only a joint inside a part can do that.
	const nameOf = new Map<string, string>([[find(netNode(GROUND)), GROUND]]);
	for (const [net, at] of written) {
		const root = find(netNode(net));
		const other = nameOf.get(root);
		if (other !== undefined && other !== net) {
			faults.push({
				code: 'nets_joined',
				at,
				message: `${net} and ${other} are one conductor inside a part. Use one name for both.`
			});
		} else nameOf.set(root, net);
	}
	for (const instance of instances) {
		const rail = netNameOf(instance);
		if (rail === null) continue;
		const root = find(netNode(rail));
		const other = nameOf.get(root);
		if (other !== undefined && other !== rail) {
			faults.push({
				code: 'nets_joined',
				at: `parts.${instance.name}`,
				message: `${instance.name} is the rail ${rail}, and its pin is on ${other}. Use ${rail}, or set its net parameter.`
			});
		} else nameOf.set(root, rail);
	}
	if (faults.length > before) return null;

	const groups = new Map<string, Array<{ instance: Instance; pin: string }>>();
	for (const instance of instances) {
		for (const pin of pinsOf.get(instance.name)!) {
			const root = find(pinNode(instance.name, pin));
			if (!groups.has(root)) groups.set(root, []);
			groups.get(root)!.push({ instance, pin });
		}
	}

	// The same joints as the app's own connectivity, which knows nothing but
	// points: a tie between the pins of each net, and a ground symbol on 0 V.
	const ties: Array<readonly [Point, Point]> = [];
	const at = (instance: Instance, name: string) =>
		pinPosition(instance, definitionFor(instance).pins.find((pin) => pin.name === name)!);
	const reference: Instance = {
		id: 'reference',
		kind: 'ground',
		name: 'reference',
		x: -1e5,
		y: 0,
		rotation: 0,
		params: defaultParams('ground')
	};
	const nets: JoinedNet[] = [];
	for (const [root, pins] of groups) {
		for (let i = 1; i < pins.length; i++) {
			ties.push([at(pins[i - 1].instance, pins[i - 1].pin), at(pins[i].instance, pins[i].pin)]);
		}
		const name = nameOf.get(root) ?? null;
		if (name === GROUND) ties.push([at(pins[0].instance, pins[0].pin), at(reference, 'g')]);
		nets.push({ name, pins: pins.map(({ instance, pin }) => `${instance.name}.${pin}`) });
	}
	const connectivity = buildConnectivity(asSchematic([...instances, reference]), ties);
	const names = new Map<number, string>();
	for (const [root, pins] of groups) {
		const name = nameOf.get(root);
		const index = connectivity.netOfPin.get(pinKey(pins[0].instance.id, pins[0].pin));
		if (name !== undefined && name !== GROUND && index !== undefined) names.set(index, name);
	}
	return { instances, nets, connectivity, names };
}

export const asSchematic = (instances: Instance[]): Schematic => ({ instances, wires: [] });
