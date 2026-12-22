/**
 * The language a circuit is described in: named parts, and what each of their
 * pins is on. See docs/design/agents.md.
 *
 * The schemas here are the one statement of its shape. Whatever takes a
 * description, over MCP or from a file, is checked by them, and an unknown
 * key is a fault rather than something silently left out.
 */

import { z } from 'zod';
import type { JumperColour } from '$lib/breadboard/lower';
import type { Analysis as AppAnalysis } from '$lib/format';
import { choices, Refusal, type Fault } from './faults';

/** A quantity: `"4k7"`, `"5 ms"`, or a number in the base unit. */
export const Value = z.union([z.string().max(200), z.number()]);

export const ANALYSES = ['transient', 'ac', 'dc'] as const;
export type Analysis = (typeof ANALYSES)[number];

/** An analysis as it is called here. The app has another name for a sweep in frequency. */
export const analysisOf = (app: AppAnalysis): Analysis => (app === 'frequency' ? 'ac' : app);
export const appAnalysis = (analysis: Analysis): AppAnalysis => (analysis === 'ac' ? 'frequency' : analysis);

const Part = z.strictObject({
	type: z.string().describe('Part type, from search_parts. Example: resistor, ic:ArduinoUno'),
	params: z
		.record(z.string(), Value)
		.optional()
		.describe('Values, with or without units. Example: {"resistance": "4k7"}. The rest keep their defaults'),
	pins: z
		.record(z.string(), z.string().nullable())
		.optional()
		.describe('What each pin is on: a net name ("out", "GND") or another pin ("U1.D13"). null leaves it open'),
	holes: z
		.record(z.string(), z.string())
		.optional()
		.describe('Breadboard only. Hole of each leg. Example: {"anode": "c16"}. The rest are chosen')
});

/** The colours the app has for a jumper. */
const COLOURS = ['red', 'black', 'blue', 'green', 'yellow', 'orange', 'white'] as const satisfies readonly JumperColour[];

const JumperShape = z.strictObject({
	from: z.string().describe('A hole, "c12" or "top-3", or a socket of an Uno, "U1.D13"'),
	to: z.string(),
	colour: z.enum(COLOURS).optional()
});

const Jumpers = z.array(JumperShape).max(400);

const Run = z.strictObject({
	stop: Value.optional().describe('How long to simulate. Example: "5 ms"'),
	analysis: z.enum(ANALYSES).optional(),
	ac_start: Value.optional(),
	ac_stop: Value.optional(),
	dc_source: z.string().optional(),
	dc_start: Value.optional(),
	dc_stop: Value.optional(),
	dc_step: Value.optional(),
	temperature: z.number().optional().describe('In °C'),
	logic_family: z.string().optional(),
	sample: z.number().int().min(0).optional().describe('Seed that spreads values within their tolerance. 0 is nominal')
});

export const Description = z.strictObject({
	view: z.enum(['schematic', 'breadboard']).optional().describe('schematic unless said'),
	parts: z.record(z.string(), Part).describe('The parts, by name. Example: R1, C1, U1'),
	jumpers: Jumpers.optional().describe(
		'Breadboard only. Leave out to have them chosen. If given, the board has exactly these, and every leg needs its hole'
	),
	probes: z.array(z.string()).max(8).optional().describe('Nets or pins the app plots. The named nets unless said'),
	run: Run.optional()
});

/** Marks a shape whose description is enough to send to an agent. A value is checked against all of it. */
export const BRIEF = 'brief';

const nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const brief = <T extends z.ZodType>(schema: T, description?: string) => nullable(schema).meta({ description, [BRIEF]: true });

/** The same shape with only what changes: a JSON merge patch, where null removes. */
export const Patch = z.strictObject({
	parts: z
		.record(
			z.string(),
			z
				.strictObject({
					type: z.string().optional(),
					params: brief(z.record(z.string(), Value.nullable())),
					pins: brief(z.record(z.string(), z.string().nullable())),
					holes: brief(z.record(z.string(), z.string().nullable()))
				})
				.nullable()
		)
		.optional()
		.describe('Parts to add or change, by name. null removes one. A pin at null is left open. Holes at null are chosen again'),
	jumpers: brief(Jumpers, 'All of them, or null to have them chosen again'),
	probes: z.array(z.string()).max(8).nullable().optional(),
	run: brief(
		z.strictObject({
			stop: nullable(Value),
			analysis: nullable(z.enum(ANALYSES)),
			ac_start: nullable(Value),
			ac_stop: nullable(Value),
			dc_source: nullable(z.string()),
			dc_start: nullable(Value),
			dc_stop: nullable(Value),
			dc_step: nullable(Value),
			temperature: nullable(z.number()),
			logic_family: nullable(z.string()),
			sample: nullable(z.number().int().min(0))
		}),
		'As in write_circuit. null puts a field back'
	)
});

export type Description = z.infer<typeof Description>;
export type Patch = z.infer<typeof Patch>;
export type RunSpec = z.infer<typeof Run>;
export type PartSpec = z.infer<typeof Part>;
export type JumperSpec = z.infer<typeof JumperShape>;

/** Check `value` against a schema, turning everything wrong with it into faults. */
export function readAs<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
	const read = schema.safeParse(value, { reportInput: true });
	if (read.success) return read.data;
	throw new Refusal(read.error.issues.flatMap((issue) => faultsOf(issue, schema)));
}

function faultsOf(issue: z.core.$ZodIssue, schema: z.ZodType): Fault[] {
	const at = issue.path.join('.');
	if (issue.code === 'unrecognized_keys') {
		const known = keysAt(schema, issue.path);
		return issue.keys.map((key) => ({
			code: 'unknown_field',
			at: [...issue.path, key].join('.'),
			message: `There is no field ${key}.`,
			...choices(key, known)
		}));
	}
	const here = at ? { at } : {};
	const name = String(issue.path.at(-1) ?? 'This');
	if (issue.input === undefined) return [{ code: 'missing_field', ...here, message: `${name} is required.` }];
	if (issue.code === 'invalid_value') {
		const valid = issue.values.map(String);
		return [{ code: 'invalid_field', ...here, message: `${name} cannot be that.`, ...choices(String(issue.input), valid) }];
	}
	// The one union there is.
	if (issue.code === 'invalid_union') return [{ code: 'invalid_field', ...here, message: `${name} is a number or a short text.` }];
	return [{ code: 'invalid_field', ...here, message: `${issue.message}.` }];
}

/** The fields an object in a schema has, at a path into a value of it. */
function keysAt(schema: z.ZodType, path: readonly PropertyKey[]): string[] {
	let here: unknown = schema;
	for (const step of [...path, null]) {
		while (here instanceof z.ZodOptional || here instanceof z.ZodNullable) here = here.unwrap();
		if (step === null) break;
		if (here instanceof z.ZodObject) here = (here.shape as Record<string, unknown>)[String(step)];
		else if (here instanceof z.ZodRecord) here = here.valueType;
		else return [];
	}
	return here instanceof z.ZodObject ? Object.keys(here.shape) : [];
}
