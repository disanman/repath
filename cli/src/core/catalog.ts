/**
 * The app's part catalog as data: what there is, and what one part takes.
 */

import { entryRefusal } from '$lib/entry';
import { searchParts, BUILT_IN } from '$lib/parts/library';
import {
	DIODE_PRESETS,
	REGULATOR_PRESETS,
	chipOf,
	defaultParams,
	definitionFor,
	definitionOf,
	isAdvanced,
	isKnownKind,
	validateParam,
	type ParamDef
} from '$lib/schematic/model';
import { formatWithUnit, parseQuantity, parseValue } from '$lib/units';
import { choices, nearest, type Fault } from './faults';
import { sitting } from './holes';

export type Params = Record<string, number | string>;

/** Symbols of a drawing that are not parts of a circuit, and how to say what they say. */
const SYMBOLS: Readonly<Record<string, string>> = {
	ground: 'Ground is a net, not a part. Put pins on GND.',
	label: 'A label is not a part. Put pins on the same net name.',
	port: 'A port is not a part. It belongs to the inside of a block.',
	probe: 'A probe is not a part. List what to watch in probes.'
};

export const isSymbol = (kind: string): boolean => Object.hasOwn(SYMBOLS, kind);

const PARTS = BUILT_IN.filter((entry) => !isSymbol(entry.kind));

export interface PartSummary {
	type: string;
	name: string;
	description: string;
}

/** Part types that fit a query, best first, and how many there are in all. */
export function searchTypes(query: string, limit: number): { parts: PartSummary[]; total: number } {
	const found = searchParts(PARTS, query);
	return {
		parts: found
			.slice(0, limit)
			.map((entry) => ({ type: entry.kind, name: entry.label, description: entry.description })),
		total: found.length
	};
}

/** The type meant by `text`: as listed, without the `ic:`, or in another case. */
export function resolveType(text: string, at: string, faults: Fault[]): string | null {
	const folded = text.trim().toLowerCase();
	if (isSymbol(folded)) {
		faults.push({ code: 'not_a_part', at, message: SYMBOLS[folded] });
		return null;
	}
	const exact = PARTS.find(
		({ kind }) => kind.toLowerCase() === folded || kind.toLowerCase() === `ic:${folded}`
	);
	if (exact) return exact.kind;
	// A block or an imported part of the circuit at hand.
	if (isKnownKind(text) && !BUILT_IN.some((entry) => entry.kind === text)) return text;

	const similar = searchParts(PARTS, text).slice(0, 5).map((entry) => entry.kind);
	// What the words find says more than how they are spelt: a transistor is not a resistor.
	const near =
		similar.length === 1
			? similar[0]
			: (nearest(text, similar.length > 0 ? similar : PARTS.map((entry) => entry.kind)) ??
				similar.find((kind) => kind.toLowerCase().includes(folded)));
	faults.push({
		code: 'unknown_type',
		at,
		message: `There is no part type ${quoted(text)}.`,
		...(similar.length > 0 ? { valid: similar } : {}),
		...(near ? { did_you_mean: near } : {})
	});
	return null;
}

export const quoted = (text: string) => `“${text.length > 60 ? `${text.slice(0, 60)}…` : text}”`;

/** The unit a value is written in. A source's is told by its kind, since the app prints no unit there. */
export function unitOf(kind: string, param: ParamDef): string {
	if (param.unit !== '' || (param.key !== 'value' && param.key !== 'offset')) return param.unit;
	return kind === 'vsource' ? 'V' : kind === 'isource' ? 'A' : '';
}

/** The parameters of a type somebody can set by hand. */
export const settable = (kind: string): ParamDef[] => definitionOf(kind).params.filter((param) => !param.hidden);

/** What a choice fills in besides itself, as picking a 1N5819 does in the inspector. */
export function presetOf(kind: string, params: Params): Params {
	if (kind === 'diode') return DIODE_PRESETS[String(params.model)] ?? {};
	if (kind === 'regulator') return REGULATOR_PRESETS[String(params.part)] ?? {};
	return {};
}

/** What a type's parameters are until they are set, given the choices already made. */
export function startingParams(kind: string, given: Params = {}): Params {
	const params = defaultParams(kind);
	return { ...params, ...presetOf(kind, { ...params, ...given }) };
}

/** One value as it was written, as the document holds it, or null with the fault noted. */
export function readParam(
	kind: string,
	key: string,
	value: number | string,
	at: string,
	faults: Fault[]
): number | string | null {
	const param = settable(kind).find((p) => p.key === key);
	if (!param) {
		const hidden = definitionOf(kind).params.some((p) => p.key === key);
		faults.push(
			hidden
				? { code: 'unknown_param', at, message: `${key} cannot be set here.` }
				: {
						code: 'unknown_param',
						at,
						message: `${kind} has no parameter ${quoted(key)}.`,
						...choices(key, settable(kind).map((p) => p.key))
					}
		);
		return null;
	}
	if (param.choices) {
		const allowed = param.choices.map((c) => c.value);
		const chosen = allowed.find((choice) => choice.toLowerCase() === String(value).toLowerCase());
		if (chosen !== undefined) return chosen;
		faults.push({
			code: 'invalid_value',
			at,
			message: `${quoted(String(value))} is not a ${key}.`,
			...choices(String(value), allowed)
		});
		return null;
	}
	if (typeof param.default === 'string') return String(value);

	const unit = unitOf(kind, param);
	const read = typeof value === 'number' ? value : readNumber(value, param.max === 1 ? SHARE : unit);
	if (read === null) {
		faults.push({
			code: 'invalid_value',
			at,
			message: `${entryRefusal(String(value), unit)} Example: ${quoted(writeParam(kind, param, param.default).toString())}.`
		});
		return null;
	}
	const refused = validateParam(param, read);
	if (refused) {
		faults.push({ code: 'out_of_range', at, message: refused });
		return null;
	}
	return read;
}

/** The unit of a part of one, such as a duty or the position of a potentiometer. */
export const SHARE = 'of 1';

function readNumber(text: string, unit: string): number | null {
	if (unit === SHARE) {
		// As often said in percent.
		const percent = readNumber(text, '%');
		return percent !== null && text.includes('%') ? percent / 100 : percent;
	}
	const direct = parseQuantity(text, unit);
	if (direct !== null || unit === '') return direct;
	// Units with no prefixes of their own: `5%`, `100 ppm/°C`, `90°`.
	const trimmed = text.trim();
	return trimmed.endsWith(unit) ? parseValue(trimmed.slice(0, -unit.length)) : null;
}

/** Units an engineering prefix goes in front of. */
const PREFIXED = new Set(['Ω', 'F', 'H', 'V', 'A', 'Hz', 's', 'W']);

/** A value as a person would write it, when that says exactly the same; else the number. */
export function writeParam(kind: string, param: ParamDef, value: number | string): number | string {
	const unit = unitOf(kind, param);
	if (typeof value !== 'number' || !PREFIXED.has(unit)) return value;
	return writeQuantity(value, unit);
}

export function writeQuantity(value: number, unit: string): number | string {
	const text = formatWithUnit(value, unit, 9);
	return parseQuantity(text, unit) === value ? text : value;
}

/** A quantity as somebody wrote it, in `unit`. A bare number is in it already. */
export function readQuantity(value: number | string, unit: string, at: string, faults: Fault[]): number | null {
	const read = typeof value === 'number' ? value : readNumber(value, unit);
	if (read !== null && Number.isFinite(read)) return read;
	faults.push({ code: 'invalid_value', at, message: entryRefusal(String(value), unit === SHARE ? '' : unit) });
	return null;
}

export interface PinDetail {
	name: string;
	signal: 'analog' | 'logic in' | 'logic out' | 'logic in/out';
	/** Pins that are the same conductor inside the part. */
	same_as?: string[];
	/** 0 V already, with nothing connected. */
	ground?: true;
}

export interface ParamDetail {
	name: string;
	label: string;
	unit?: string;
	default: number | string;
	choices?: string[];
	min?: number;
	max?: number;
	/** It only matters with another parameter at one of these values. */
	only_when?: string;
	description?: string;
	/** Rarely worth changing. */
	advanced?: true;
}

export interface PartDetail extends PartSummary {
	/** What names of this part begin with, by custom. */
	name_prefix: string;
	pins: PinDetail[];
	params: ParamDetail[];
	/** What the model leaves out. */
	/** How it goes on a breadboard, in words. */
	breadboard: string;
	caveat?: string;
}

/** Everything needed to use one type of part. `kind` comes from `resolveType`. */
export function describeType(kind: string): PartDetail {
	const def = definitionFor({ id: '', kind, name: '', x: 0, y: 0, rotation: 0, params: startingParams(kind) });
	const entry = PARTS.find((part) => part.kind === kind);
	const joined = chipOf(kind)?.joined ?? [];
	return {
		type: kind,
		name: def.label,
		description: entry?.description ?? '',
		name_prefix: def.prefix,
		pins: def.pins.map((pin) => {
			const same = joined.find((list) => list.includes(pin.name))?.filter((name) => name !== pin.name);
			return {
				name: pin.name,
				signal:
					pin.domain === 'analog'
						? 'analog'
						: pin.direction === 'inout'
							? 'logic in/out'
							: pin.direction === 'in'
								? 'logic in'
								: 'logic out',
				...(same ? { same_as: same } : {}),
				...(pin.reference ? { ground: true as const } : {})
			};
		}),
		params: settable(kind).map((param) => ({
			name: param.key,
			label: param.label,
			...(unitOf(kind, param) ? { unit: unitOf(kind, param) } : {}),
			default: writeParam(kind, param, param.default),
			...(param.choices ? { choices: param.choices.map((c) => c.value) } : {}),
			...(param.min !== undefined ? { min: param.min } : {}),
			...(param.max !== undefined ? { max: param.max } : {}),
			...(param.visibleWhen
				? { only_when: `${param.visibleWhen.key} is ${param.visibleWhen.values.join(' or ')}` }
				: {}),
			...(param.description ? { description: param.description } : {}),
			...(isAdvanced(param) ? { advanced: true as const } : {})
		})),
		breadboard: sitting(kind),
		...(entry?.caveat ? { caveat: entry.caveat } : {})
	};
}
