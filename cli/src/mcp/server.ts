/**
 * The tools over MCP, on stdin and stdout and nowhere else. There is no network
 * listener here, and no option for one.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { z } from 'zod';
import { Refusal, type Fault } from '../core/faults';
import { readAs } from '../core/language';
import { Workspace } from '../host/workspace';
import { version } from '../../package.json';
import { GUIDE, INSTRUCTIONS } from './guide';
import { jsonOf } from './schema';
import { Shown, toolsOf, type Tool } from './tools';

export function serve(folder: string): void {
	// Standard output is the protocol's: one stray line on it and the client gives up.
	console.log = console.info = console.debug = console.error;
	const files = new Workspace(folder);
	serveStdio(() => {
		const server = new McpServer({ name: 'repath', title: 'repath', version }, { instructions: INSTRUCTIONS });
		for (const tool of toolsOf(files)) register(server, tool);
		server.registerResource(
			'guide',
			'repath://guide',
			{ title: 'How to describe a circuit', description: 'The language of write_circuit and edit_circuit', mimeType: 'text/markdown' },
			(uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: GUIDE }] })
		);
		return server;
	});
	console.error(`repath: serving the circuits in ${files.root}`);
}

function register(server: McpServer, tool: Tool): void {
	server.registerTool(
		tool.name,
		{
			title: tool.title,
			description: tool.description,
			// `readAs` checks what comes in: its faults say what would have been right, and the SDK's do not.
			inputSchema: sent(tool.input, 'input', (value) => ({ value })),
			outputSchema: sent(tool.output, 'output', tool.output['~standard'].validate),
			annotations: {
				readOnlyHint: tool.reads ?? false,
				// Of a tool that only reads, these two say nothing.
				...(tool.reads ? {} : { destructiveHint: true, idempotentHint: tool.repeats ?? false }),
				openWorldHint: false
			}
		},
		async (args: unknown, ctx) => {
			const { signal, notify, _meta } = ctx.mcpReq;
			const token = _meta?.progressToken;
			let steps = 0;
			const progress = (message: string) => {
				if (token === undefined) return;
				const params = { progressToken: token, progress: ++steps, message };
				// A client that is gone cannot be told, and the answer will find that out.
				void notify({ method: 'notifications/progress', params }).catch(() => {});
			};
			try {
				const given = await tool.run(readAs(tool.input, args ?? {}), { signal, progress });
				const answer = clean(given instanceof Shown ? given.answer : given) as Record<string, unknown>;
				const picture =
					given instanceof Shown ? [{ type: 'image' as const, data: given.png.toString('base64'), mimeType: 'image/png' }] : [];
				return { content: [{ type: 'text' as const, text: JSON.stringify(answer) }, ...picture], structuredContent: answer };
			} catch (cause) {
				if (signal.aborted) throw cause;
				return { content: [{ type: 'text' as const, text: JSON.stringify({ faults: clean(faultsIn(cause)) }) }], isError: true };
			}
		}
	);
}

function faultsIn(cause: unknown): Fault[] {
	if (cause instanceof Refusal) return cause.faults;
	// Ours to fix, not the agent's. The detail may hold a path, so it stays on this machine.
	console.error(cause);
	return [{ code: 'internal', message: 'repath failed. The request may be right. The log of the server has the detail.' }];
}

type Validate = z.ZodType['~standard']['validate'];

/** A schema with its own way to say its shape, and to check a value. */
function sent(schema: z.ZodType, io: 'input' | 'output', validate: Validate) {
	const json = () => jsonOf(schema, io);
	return { '~standard': { version: 1 as const, vendor: 'repath', validate, jsonSchema: { input: json, output: json } } };
}

/** The most of one text from a circuit that is passed on. A link is the only thing longer, and is ours. */
const TEXT_LIMIT = 2000;
// Controls, and the marks that hide text or turn it round.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** An answer with the text in it made plain. Names and values come from whoever made the file. */
function clean(value: unknown, key = ''): unknown {
	if (typeof value === 'string') {
		const text = value.replace(HIDDEN, '');
		return key === 'url' || text.length <= TEXT_LIMIT ? text : `${text.slice(0, TEXT_LIMIT)}…`;
	}
	if (Array.isArray(value)) return value.map((item) => clean(item));
	if (value === null || typeof value !== 'object') return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([, item]) => item !== undefined)
			.map(([name, item]) => [name.replace(HIDDEN, ''), clean(item, name)])
	);
}
