/** `repath`: circuits from a terminal. */

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { DEFAULT_CLOCK } from '$lib/schematic/chips-mcu';
import { describe, readCircuit, writeCircuit, type Check } from './core/circuit';
import { Refusal, sentence } from './core/faults';
import { Description, readAs } from './core/language';
import { QuestionSchema } from './core/question';
import { simulate, type Answer } from './core/simulate';
import { loadEngine } from './host/engine';
import { draw } from './host/picture';
import { isCompiler, serveCompiler, warm } from './host/compiler';
import { isRun, serveRun } from './host/runner';
import { serve } from './mcp/server';

const USAGE = `repath <command>

  check <file>                 Say what is wrong with a circuit
  show <file>                  Print a circuit as its description
  build <description> <file>   Make a circuit from a description (- reads it from the input)
  run <file>                   Simulate a circuit and measure it
  draw <file> <picture>        Draw a circuit as a PNG
  mcp --dir <folder>           Serve the circuits in a folder to an AI agent, over stdio
      --warm                   Build the Arduino core at the start, so that no sketch waits for it

Options for run
  -s, --signal <signal>        V(net), V(R1.a), V(a,b) or I(R1). Repeat for more
  -a, --at <time>              Read every signal at this time, or frequency. Repeat for more
      --stop <time>            How long to simulate
      --from <time>            Measure from this time on
      --ac                     Sweep in frequency
      --question <json file>   More to ask, in the shape of the simulate tool: actions, limits, dc sweeps.
                               With limits, the exit code is 1 when one is not kept
      --json                   Print the answer as JSON`;

const EXIT = { fine: 0, wrong: 1, usage: 2 } as const;

class UsageError extends Error {}

async function main(args: string[]): Promise<number> {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			signal: { type: 'string', short: 's', multiple: true },
			at: { type: 'string', short: 'a', multiple: true },
			stop: { type: 'string' },
			from: { type: 'string' },
			ac: { type: 'boolean' },
			question: { type: 'string' },
			json: { type: 'boolean' },
			dir: { type: 'string' },
			warm: { type: 'boolean' },
			help: { type: 'boolean', short: 'h' }
		}
	});
	const [command, ...rest] = positionals;
	if (values.help) {
		console.log(USAGE);
		return EXIT.fine;
	}
	const file = (index: number, what: string): string => {
		if (!rest[index]) throw new UsageError(`Name the ${what}.`);
		return rest[index];
	};
	switch (command) {
		case 'check': {
			const { checks } = readCircuit(readFileSync(file(0, 'file'), 'utf8'));
			report(checks);
			if (checks.length === 0) console.log('Nothing wrong.');
			return checks.some((check) => check.level === 'error') ? EXIT.wrong : EXIT.fine;
		}
		case 'show':
			console.log(JSON.stringify(describe(readCircuit(readFileSync(file(0, 'file'), 'utf8'))), null, 2));
			return EXIT.fine;
		case 'build': {
			const from = file(0, 'description');
			const to = file(1, 'file to write');
			const { text, notes } = writeCircuit(readAs(Description, readJson(from === '-' ? 0 : from, 'description')));
			writeFileSync(to, text);
			report([...readCircuit(text).checks, ...notes]);
			return EXIT.fine;
		}
		case 'draw': {
			const picture = file(1, 'picture to write');
			const { png } = await draw(readCircuit(readFileSync(file(0, 'file'), 'utf8')), { width: 1600, height: 1600 });
			writeFileSync(picture, png);
			return EXIT.fine;
		}
		case 'run': {
			const circuit = readCircuit(readFileSync(file(0, 'file'), 'utf8'));
			const given = {
				...(values.question ? (readJson(values.question, 'question') as object) : {}),
				...(values.ac ? { analysis: 'ac' } : {}),
				...(values.signal ? { signals: values.signal } : {}),
				...(values.at ? { at: values.at } : {}),
				...(values.stop ? { stop: values.stop } : {}),
				...(values.from ? { from: values.from } : {})
			};
			const asked = readAs(QuestionSchema, given);
			loadEngine();
			const answer = await simulate(circuit, asked);
			console.log(values.json ? JSON.stringify(answer, null, 2) : table(answer));
			return answer.limits?.passed === false ? EXIT.wrong : EXIT.fine;
		}
		case 'mcp':
			if (!values.dir) throw new UsageError('Name the folder of circuits with --dir.');
			serve(values.dir);
			if (values.warm) warm(DEFAULT_CLOCK);
			return EXIT.fine;
		case undefined:
			throw new UsageError('Name a command.');
		default:
			throw new UsageError(`There is no command ${command}.`);
	}
}

function readJson(from: string | 0, what: string): unknown {
	try {
		return JSON.parse(readFileSync(from, 'utf8'));
	} catch (cause) {
		if (!(cause instanceof SyntaxError)) throw cause;
		throw new Refusal([{ code: 'unreadable', message: `The ${what} is not JSON. ${cause.message}` }]);
	}
}

function report(checks: readonly Check[]): void {
	for (const { level, message } of checks) console.log(`${level}: ${message}`);
}

/** An answer as lines a person can read: one for each signal. */
function table(answer: Answer): string {
	const lines: string[] = [];
	const line = (name: string, fields: object) => {
		const shown = Object.entries(fields)
			.filter(([, value]) => value !== undefined)
			.map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`);
		lines.push(`${name}  ${shown.join('  ')}`);
	};
	for (const [name, reading] of Object.entries(answer.signals)) line(name, reading);
	if (answer.analysis === 'transient') {
		for (const [name, led] of Object.entries(answer.leds ?? {})) line(name, led);
		for (const [name, { serial, ...said }] of Object.entries(answer.chips ?? {})) {
			line(name, said);
			if (serial) lines.push(serial);
		}
		for (const burned of answer.burned_out ?? []) line(`${burned.part} burned out`, { ...burned, part: undefined });
		if (answer.partial) lines.push(`Stopped at ${answer.simulated_s} s of ${answer.partial.wanted_s} s. ${answer.partial.reason}`);
	}
	for (const { signal, measure, passed, ...rest } of answer.limits?.results ?? []) {
		line(`${passed ? 'pass' : 'FAIL'}  ${signal}${measure ? ` ${measure}` : ''}`, rest);
	}
	return lines.join('\n');
}

// A run, and the compiler, are threads of this same file. See host/runner.ts and host/compiler.ts.
if (isRun()) await serveRun();
else if (isCompiler()) serveCompiler();
else {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (cause) {
		const usage = cause instanceof UsageError || (cause as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
		if (cause instanceof Refusal) for (const fault of cause.faults) console.error(`error: ${sentence(fault)}`);
		else console.error(usage ? `${(cause as Error).message}\n\n${USAGE}` : `error: ${(cause as Error).message}`);
		process.exitCode = usage ? EXIT.usage : EXIT.wrong;
	}
}
