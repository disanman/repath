/** What the page says of each recorded call. All of it comes out of the recording: nothing here is written by hand. */

import steps from './flasher.json';

interface Fault {
	message: string;
	did_you_mean?: string;
}
interface PartChange {
	params?: Record<string, unknown>;
	pins?: object;
}

const three = (value: number) => String(Number(value.toPrecision(3)));

/** The parts a call names, with the new value where a value is all that changes. */
function parts(changed: Record<string, PartChange>): string {
	return Object.entries(changed)
		.map(([name, { pins, params }]) => (pins ? name : `${name} ${Object.values(params ?? {}).join(' ')}`))
		.join(' ');
}

function asked({ tool, arguments: given }: (typeof steps)[number]): string {
	const args = given as { circuit?: { parts: never }; changes?: { parts: never }; signals?: string[]; file: string };
	if (args.circuit) return parts(args.circuit.parts);
	if (args.changes) return parts(args.changes.parts);
	return tool === 'simulate' ? (args.signals ?? []).join(' ') : args.file;
}

function answered({ answer }: (typeof steps)[number]): { text: string; bad: boolean } {
	const said = answer as {
		faults?: Fault[];
		checks?: Array<{ message: string }>;
		leds?: Record<string, { frequency_hz?: number }>;
		characters?: number;
	};
	if (said.faults) {
		const [{ message, did_you_mean }, ...rest] = said.faults;
		const more = rest.length > 0 ? ` And ${rest.length} more.` : '';
		return { text: `${message}${did_you_mean ? ` Did you mean ${did_you_mean}?` : ''}${more}`, bad: true };
	}
	if (said.leds) {
		const each = Object.entries(said.leds).map(([name, { frequency_hz: hz }]) => `${name} flashes at ${three(hz ?? 0)} Hz`);
		return { text: `${each.join(', ')}.`, bad: false };
	}
	if (said.characters) return { text: `A link of ${said.characters} characters.`, bad: false };
	return { text: said.checks?.length ? said.checks.map((check) => check.message).join(' ') : 'Drawn. Nothing to warn of.', bad: false };
}

const plain = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

export const told = steps.map((step) => ({ tool: step.tool, asked: asked(step), ...answered(step) }));

/** The calls as the page's list. They are in the page itself, so they are read before any script comes. */
export const listed = told
	.map(
		({ tool, asked, text, bad }) =>
			`<li><button type="button" aria-pressed="false"><b>${tool}</b> ${plain(asked)}</button><p${bad ? ' class="bad"' : ''}>${plain(text)}</p></li>`
	)
	.join('\n');
