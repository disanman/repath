/**
 * What an agent can do. Each tool is one function from checked arguments to an
 * answer; how it travels is in server.ts.
 *
 * The descriptions are what a model reads to decide, so they are kept short and
 * hold what it cannot guess.
 */

import { z } from 'zod';
import { LIBRARIES } from '$lib/arduino/messages';
import { FLASH_BYTES } from '$lib/schematic/chips-mcu';
import { LONG_LINK, shareUrl } from '$lib/share';
import { describeType, resolveType, searchTypes } from '../core/catalog';
import { chipToProgram, program, programsIn } from '../core/program';
import { describe, editCircuit, readCircuit, writeCircuit, PART_LIMIT, type Check, type Circuit } from '../core/circuit';
import { refuse, Refusal, type Fault } from '../core/faults';
import { ON_BOARD } from '../core/holes';
import { ANALYSES, BRIEF, Description, Patch } from '../core/language';
import { QuestionShape } from '../core/question';
import { compile } from '../host/compiler';
import { draw } from '../host/picture';
import { run } from '../host/runner';
import type { Workspace } from '../host/workspace';

/** The widest picture, in pixels. Beyond this a model is shown it smaller anyway. */
const WIDEST = 1600;
/** Where a link opens. */
const SITE = new URL('https://repath-lake.vercel.app/');

export interface Tool<In extends z.ZodType = z.ZodType, Out extends z.ZodType = z.ZodType> {
	name: string;
	title: string;
	description: string;
	input: In;
	output: Out;
	/** It changes nothing. */
	reads?: true;
	/** Called again with the same arguments, it changes nothing more. */
	repeats?: true;
	run: (args: z.infer<In>, call: Call) => Promise<z.input<Out> | Shown<z.input<Out>>> | z.input<Out>;
}

/** The call a tool is answering. */
export interface Call {
	/** Set off when nobody waits for the answer any more. */
	signal: AbortSignal;
	/** Tell the client that the work goes on, where it asked to be told. */
	progress: (step: string) => void;
}

/** An answer with a picture beside it. */
export class Shown<T = unknown> {
	constructor(
		readonly answer: T,
		readonly png: Buffer
	) {}
}

const tool = <In extends z.ZodType, Out extends z.ZodType>(definition: Tool<In, Out>) => definition as unknown as Tool;

const File = z.string().describe('A circuit file. Example: "filter.repath"');
const Revision = z.string().describe('The revision your last read or write of the file returned');

const Checks = z
	.array(z.object({ level: z.enum(['error', 'warning', 'note']), message: z.string() }))
	.describe('An error keeps it from running. A warning looks wrong. A note is only information');

const Saved = z.object({ file: z.string(), revision: z.string(), checks: Checks });

const saved = (file: string, revision: string, circuit: Circuit, notes: Check[] = []) => ({
	file,
	revision,
	checks: [...circuit.checks, ...notes]
});

/** Said in words instead of a schema: what each run may or may not have, and names itself in the answer. */
const inWords = <T extends z.ZodType>(schema: T, description: string) => schema.meta({ description, [BRIEF]: true });

const Level = z.union([z.number(), z.string()]);

const Reading = z.object({
	unit: z.string(),
	min: z.number().optional(),
	max: z.number().optional(),
	average: z.number().optional(),
	rms: z.number().optional(),
	peak_to_peak: z.number().optional(),
	frequency_hz: z.number().optional(),
	duty: z.number().optional(),
	rise_time_s: z.number().optional(),
	overshoot: z.number().optional(),
	final: Level.optional(),
	peak: inWords(z.object({ frequency_hz: z.number(), gain_db: z.number() }), 'ac: the greatest gain, and where').optional(),
	corners_hz: z.array(z.number()).optional().describe('Where the gain is 3 dB below its peak'),
	steepest: inWords(
		z.object({ input: z.number(), slope: z.number() }),
		'dc: where it changes fastest, and how much for each unit of the source'
	).optional(),
	at: inWords(
		z.array(
			z.object({
				time_s: z.number().optional(),
				value: Level.optional(),
				input: z.number().optional(),
				frequency_hz: z.number().optional(),
				gain_db: z.number().optional(),
				phase_deg: z.number().optional()
			})
		),
		'The readings asked for with at'
	).optional()
});

export const toolsOf = (files: Workspace): Tool[] => [
	tool({
		name: 'search_parts',
		title: 'Search parts',
		description: 'Find part types by name or use. Example: "op amp", "led", "uno", "nand". Then use describe_parts for the pins.',
		input: z.strictObject({
			query: z.string().max(200).optional().describe('Leave out to list every type'),
			limit: z.number().int().min(1).max(200).default(10)
		}),
		output: z.object({
			parts: z.array(z.object({ type: z.string(), name: z.string(), description: z.string() })),
			total: z.number().describe('How many fit, shown or not'),
			note: z.string().optional()
		}),
		reads: true,
		run: ({ query, limit }) => {
			const found = searchTypes(query ?? '', limit);
			if (found.total > 0) return found;
			return { ...found, note: 'No part fits. Search for one kind of part, or leave out query to list every type.' };
		}
	}),

	tool({
		name: 'describe_parts',
		title: 'Describe parts',
		description:
			'The pins and the parameters of part types, with units, defaults, choices and ranges, and their legs on a breadboard. Ask for all you need at once.',
		input: z.strictObject({
			types: z.array(z.string().max(100)).min(1).max(20).describe('Types from search_parts. Example: ["resistor", "ic:ArduinoUno"]')
		}),
		output: z.object({
			parts: z.array(
				z.object({
					type: z.string(),
					name: z.string(),
					description: z.string(),
					name_prefix: z.string().describe('What names of this part begin with. Example: R, for R1'),
					pins: z.array(
						z.object({
							name: z.string(),
							signal: z.string(),
							same_as: z.array(z.string()).optional().describe('Pins that are one conductor with this one'),
							ground: z.boolean().optional().describe('0 V already')
						})
					),
					params: inWords(
						z.array(
							z.object({
								name: z.string(),
								label: z.string(),
								unit: z.string().optional(),
								default: Level,
								choices: z.array(z.string()).optional(),
								min: z.number().optional(),
								max: z.number().optional(),
								only_when: z.string().optional(),
								description: z.string().optional(),
								advanced: z.boolean().optional()
							})
						),
						'Of each: name, unit, default, and choices or a range'
					),
					breadboard: z.string().describe('How it goes on a breadboard'),
					caveat: z.string().optional().describe('What the model leaves out')
				})
			)
		}),
		reads: true,
		run: ({ types }) => {
			const faults: Fault[] = [];
			const kinds = types.map((type, i) => resolveType(type, `types.${i}`, faults));
			if (faults.length > 0) throw new Refusal(faults);
			return { parts: kinds.map((kind) => describeType(kind!)) };
		}
	}),

	tool({
		name: 'list_circuits',
		title: 'List circuits',
		description: 'The circuit files in the folder.',
		input: z.strictObject({}),
		output: z.object({
			files: z.array(z.object({ file: z.string(), bytes: z.number() })),
			more: z.boolean().describe('There are more than are listed')
		}),
		reads: true,
		run: () => files.list()
	}),

	tool({
		name: 'write_circuit',
		title: 'Write a circuit',
		description: `Create a circuit file from named parts and what each pin is on. repath draws it. No coordinates.
A pin is on a net name ("out") or on another pin ("U1.D13"). GND is 0 V, and every circuit needs it.
Example: {"parts": {"V1": {"type": "vsource", "params": {"value": "9 V"}, "pins": {"plus": "vcc", "minus": "GND"}}, "R1": {"type": "resistor", "params": {"resistance": "4k7"}, "pins": {"a": "vcc", "b": "GND"}}}}
For a breadboard, add "view": "breadboard". repath chooses the holes and the jumpers, or takes yours. These parts go on one: ${ON_BOARD.join(', ')}. 0 V is the GND of the Uno, or the minus of a battery.
At most ${PART_LIMIT} parts. If anything is wrong, nothing is written and every fault is listed. Read the checks in the answer.`,
		input: z.strictObject({
			file: File,
			circuit: Description,
			revision: Revision.optional().describe('Only to replace a file that exists: its current revision')
		}),
		output: Saved,
		run: async ({ file, circuit, revision }) => {
			const { text, notes } = writeCircuit(circuit);
			const stored = await files.write(file, revision, () => text);
			return saved(file, stored.revision, readCircuit(text), notes);
		}
	}),

	tool({
		name: 'edit_circuit',
		title: 'Edit a circuit',
		description: `Change part of a circuit. Give only what changes, in the shape of write_circuit. null removes.
Example: {"parts": {"R1": {"params": {"resistance": "2k2"}}, "C2": null}}
All of it is applied, or none. A new value moves nothing. New wiring draws the schematic again. On a breadboard it moves only what it must.`,
		input: z.strictObject({
			file: File,
			revision: Revision,
			changes: Patch,
			redraw: z.boolean().default(false).describe('Allow new wiring to replace a drawing that a person laid out')
		}),
		output: Saved,
		run: async ({ file, revision, changes, redraw }) => {
			let notes: Check[] = [];
			const stored = await files.write(file, revision, (before) => {
				const written = editCircuit(readCircuit(before!), changes, { redraw });
				notes = written.notes;
				return written.text;
			});
			return saved(file, stored.revision, readCircuit(stored.text), notes);
		}
	}),

	tool({
		name: 'read_circuit',
		title: 'Read a circuit',
		description: 'A circuit file as the description that would make it, with its checks and its revision.',
		input: z.strictObject({
			file: File,
			sketches: z.boolean().default(false).describe('Include the text of the Arduino sketches')
		}),
		output: Saved.extend({
			programs: z
				.record(z.string(), z.object({ bytes: z.number(), sketch: z.string().optional() }))
				.optional()
				.describe('What each microcontroller runs'),
			circuit: z.looseObject({}).describe('In the shape write_circuit takes. A net with no name is called by one of its pins')
		}),
		reads: true,
		run: async ({ file, sketches }) => {
			const { text, revision } = await files.read(file);
			const circuit = readCircuit(text);
			const programs = Object.entries(programsIn(circuit)).map(
				([name, { bytes, sketch }]) => [name, { bytes, ...(sketches && sketch ? { sketch } : {}) }] as const
			);
			return {
				...saved(file, revision, circuit),
				...(programs.length > 0 ? { programs: Object.fromEntries(programs) } : {}),
				circuit: describe(circuit)
			};
		}
	}),

	tool({
		name: 'program_chip',
		title: 'Program an Arduino',
		description: `Put a program in an Arduino Uno or an ATmega328P: an Arduino sketch, compiled here, or a compiled HEX file.
Libraries: ${LIBRARIES.join(', ')}. The first sketch can take a minute. If the fault is still_compiling, make the same call again. If it does not compile, nothing is written and the fault has the compiler's messages.`,
		input: z.strictObject({
			file: File,
			revision: Revision,
			part: z.string().max(100).optional().describe('The chip. Example: "U1". Needed only if there is more than one'),
			sketch: z.string().max(200_000).optional().describe('Arduino C++, with setup() and loop()'),
			hex: z.string().max(200_000).optional().describe('Intel HEX. Give this or sketch')
		}),
		output: Saved.extend({
			part: z.string(),
			bytes: z.number().describe(`Flash used, of ${FLASH_BYTES}`),
			compiler: z.string().optional().describe('What the compiler warned of')
		}),
		repeats: true,
		run: async ({ file, revision, part, sketch, hex }, { signal, progress }) => {
			if ((sketch === undefined) === (hex === undefined)) {
				refuse({ code: 'one_of', at: 'sketch', message: 'Give a sketch or a hex, and not both.' });
			}
			const before = await files.read(file);
			const chip = chipToProgram(readCircuit(before.text), part);
			// The write below refuses a stale revision. No need to compile for that.
			const stale = before.revision !== revision;
			const compiled = sketch === undefined || stale ? null : await compile(sketch, chip.clock, signal, progress);
			let bytes = 0;
			const stored = await files.write(file, revision, (text) => {
				const made = program(readCircuit(text!), chip.name, { hex: compiled?.hex ?? hex ?? '', sketch });
				bytes = made.bytes;
				return made.text;
			});
			return {
				...saved(file, stored.revision, readCircuit(stored.text)),
				part: chip.name,
				bytes,
				...(compiled?.log.trim() ? { compiler: compiled.log.trim() } : {})
			};
		}
	}),

	tool({
		name: 'simulate',
		title: 'Simulate and measure',
		description: `Run a circuit and measure it. The answer has numbers, not samples.
transient: least, greatest, average, RMS, frequency and duty of each signal, LED currents, what programs printed, and parts that burned out. actions work its buttons, switches and knobs. Example: [{"at": "0.1 s", "part": "S1", "to": "pressed", "for": "50 ms"}, {"at": "0.5 s", "part": "RV1", "set": {"position": "75%"}}]
ac: gain in dB and phase of each signal, its peak, and its -3 dB corners. One voltage source must have the param "ac": 1.
dc: walks a source from dc_start to dc_stop, and reads where each signal settles.
limits says if the circuit does what it must. Example: [{"signal": "V(out)", "min": "3.2 V", "max": "3.4 V"}]`,
		input: z.strictObject({
			file: File,
			...QuestionShape,
			timeout_s: z
				.number()
				.min(1)
				.max(120)
				.default(20)
				.describe('Real seconds the run may take. Then it stops, and measures what it has')
		}),
		output: z.object({
			file: z.string(),
			revision: z.string(),
			analysis: z.enum(ANALYSES),
			simulated_s: z.number().optional(),
			partial: inWords(
				z.object({ wanted_s: z.number(), reason: z.string() }),
				'Why it stopped early. The numbers are of the part it did'
			).optional(),
			measured_from_s: z.number().optional(),
			from_hz: z.number().optional(),
			to_hz: z.number().optional(),
			dc_source: z.string().optional(),
			input_unit: z.string().optional().describe('dc: the unit of every input'),
			from: z.number().optional(),
			to: z.number().optional(),
			signals: z.record(z.string(), Reading),
			limits: z
				.object({
					passed: z.boolean().describe('Every limit was kept, and the run got to its end'),
					results: inWords(
						z.array(
							z.object({
								signal: z.string(),
								measure: z.string().optional(),
								at: z.number().optional(),
								value: Level.optional(),
								passed: z.boolean(),
								reason: z.string().optional()
							})
						),
						'Each limit, with the value it had'
					)
				})
				.optional(),
			leds: inWords(
				z.record(
					z.string(),
					z.object({
						max_a: z.number(),
						average_a: z.number(),
						on_fraction: z.number(),
						frequency_hz: z.number().optional()
					})
				),
				'Of each LED: max_a, average_a, on_fraction, and frequency_hz if it blinks'
			).optional(),
			chips: inWords(
				z.record(
					z.string(),
					z.object({
						serial: z.string().optional(),
						serial_bytes: z.number().optional(),
						notices: z.array(z.string()).optional(),
						stopped: z.object({ reason: z.string(), time_s: z.number() }).optional()
					})
				),
				'Of each chip: serial, the end of what it printed; notices, what it used that is not simulated; stopped, if it crashed'
			).optional(),
			burned_out: inWords(
				z.array(z.object({ part: z.string(), time_s: z.number(), peak_a: z.number(), rated_a: z.number() })),
				'Parts that took more current than they can'
			).optional()
		}),
		reads: true,
		run: async ({ file, timeout_s, ...asked }, { signal }) => {
			const { text, revision } = await files.read(file);
			return { file, revision, ...(await run(text, asked, timeout_s, signal)) };
		}
	}),

	tool({
		name: 'render_circuit',
		title: 'Look at a circuit',
		description: 'A picture of the circuit as the repath app draws it: the schematic, or the breadboard. Marks on a breadboard are its warnings.',
		input: z.strictObject({
			file: File,
			width: z.number().int().min(200).max(WIDEST).default(1000).describe('Most pixels across. More for a large circuit')
		}),
		output: z.object({ file: z.string(), revision: z.string(), width: z.number(), height: z.number() }),
		reads: true,
		run: async ({ file, width: most }) => {
			const { text, revision } = await files.read(file);
			const { png, width, height } = await draw(readCircuit(text), { width: most, height: most });
			return new Shown({ file, revision, width, height }, png);
		}
	}),

	tool({
		name: 'share_link',
		title: 'Make a share link',
		description: 'A link that opens the circuit in the repath app. The circuit is in the link itself: nothing is uploaded.',
		input: z.strictObject({
			file: File,
			allow_long: z.boolean().default(false).describe(`Return the link even above ${LONG_LINK} characters`)
		}),
		output: z.object({ file: z.string(), revision: z.string(), url: z.string(), characters: z.number() }),
		reads: true,
		run: async ({ file, allow_long }) => {
			const { text, revision } = await files.read(file);
			const { document } = readCircuit(text);
			const url = await shareUrl(document, SITE);
			if (url.length > LONG_LINK && !allow_long) {
				refuse({
					code: 'too_long',
					message: `The link is ${url.length} characters, and some apps cut links longer than ${LONG_LINK}. Give the person the file ${file} instead, or set allow_long.`
				});
			}
			return { file, revision, url, characters: url.length };
		}
	})
];
