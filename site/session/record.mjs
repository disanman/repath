/**
 * Makes the recording the page replays: the calls in `calls.json`, sent to the
 * real MCP server, with what it answered and the circuit it left in the file.
 *
 * Build `cli` first, then `node site/session/record.mjs`. A test makes the same
 * calls again, so a recording that no longer happens does not stay on the page.
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'repath-session-'));
const server = spawn(process.execPath, [path('../../cli/dist/repath.mjs'), 'mcp', '--dir', folder], {
	stdio: ['pipe', 'pipe', 'inherit']
});

let heard = '';
let sent = 0;
const waiting = new Map();
server.stdout.on('data', (data) => {
	heard += data;
	const lines = heard.split('\n');
	heard = lines.pop();
	for (const line of lines) {
		const message = JSON.parse(line);
		waiting.get(message.id)?.(message);
	}
});
const say = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const ask = (method, params) =>
	new Promise((resolve) => {
		waiting.set(++sent, resolve);
		say({ id: sent, method, params });
	});

await ask('initialize', {
	protocolVersion: '2025-06-18',
	capabilities: {},
	clientInfo: { name: 'recorder', version: '1' }
});
say({ method: 'notifications/initialized' });

const steps = [];
let revision;
for (const { tool, arguments: given } of JSON.parse(readFileSync(path('calls.json'), 'utf8'))) {
	// A revision is an answer from before, so the calls cannot have it written in them.
	const args = given.revision === undefined ? given : { ...given, revision };
	const { result } = await ask('tools/call', { name: tool, arguments: args });
	const answer = JSON.parse(result.content[0].text);
	revision = answer.revision ?? revision;
	const wrote = !answer.faults && (tool === 'write_circuit' || tool === 'edit_circuit');
	steps.push({
		tool,
		arguments: args,
		answer,
		...(wrote ? { drawn: JSON.parse(readFileSync(join(folder, args.file), 'utf8')) } : {})
	});
}
server.stdin.end();
server.once('exit', () => rmSync(folder, { recursive: true, force: true }));
writeFileSync(path('flasher.json'), `${JSON.stringify(steps, null, '\t')}\n`);
