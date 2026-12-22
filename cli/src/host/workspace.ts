/**
 * The one folder circuits are read from and written to.
 *
 * A name comes from an agent, which may have been steered by a file it read,
 * so nothing outside the folder can be reached by one: not by its spelling, and
 * not through a link. The file is the only state there is, and its revision,
 * a hash of its bytes, is how a change made from a stale reading is caught.
 */

import { createHash, randomBytes } from 'node:crypto';
import { constants, realpathSync, statSync } from 'node:fs';
import { lstat, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { nearest, refuse, type Fault } from '../core/faults';

export const EXTENSION = '.repath';
export const FILE_LIMIT = 8 * 1024 * 1024;
const NAME_LIMIT = 200;
const LISTED = 200;
const DEPTH = 5;

/** Names Windows gives to devices, whatever the extension. */
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;
// Control characters, and what Windows forbids: the colon is a drive or a stream.
const FORBIDDEN = /[\u0000-\u001f\u007f<>:"|?*]/;

export interface Stored {
	text: string;
	revision: string;
}

export interface Listed {
	file: string;
	bytes: number;
}

const revisionOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex').slice(0, 12);

const codeOf = (cause: unknown) => (cause as NodeJS.ErrnoException).code;

export class Workspace {
	readonly root: string;
	/** The last write of each file, for the next to wait on. */
	private readonly writes = new Map<string, Promise<unknown>>();

	constructor(folder: string) {
		if (!statSync(folder).isDirectory()) throw new Error(`${folder} is not a folder.`);
		// The native one, as `realpath` below is: the other keeps the short names of Windows, and the two would not compare.
		this.root = realpathSync.native(folder);
	}

	async list(): Promise<{ files: Listed[]; more: boolean }> {
		const files: Listed[] = [];
		let more = false;
		const walk = async (folder: string, prefix: string, depth: number): Promise<void> => {
			const entries = await readdir(folder, { withFileTypes: true });
			entries.sort((a, b) => (a.name < b.name ? -1 : 1));
			for (const entry of entries) {
				if (files.length >= LISTED) return void (more = true);
				// A link is neither, so none is followed.
				if (entry.isDirectory()) {
					if (depth < DEPTH && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
						await walk(join(folder, entry.name), `${prefix}${entry.name}/`, depth + 1).catch(() => {});
					}
				} else if (entry.isFile() && entry.name.endsWith(EXTENSION)) {
					files.push({ file: prefix + entry.name, bytes: (await lstat(join(folder, entry.name))).size });
				}
			}
		};
		await walk(this.root, '', 0);
		return { files, more };
	}

	async read(name: string): Promise<Stored> {
		const stored = await this.peek(await this.locate(name));
		if (stored) return stored;
		const { files } = await this.list();
		const names = files.map(({ file }) => file);
		// By the names alone: the ending is the same in all of them, and would make any two look alike.
		const stem = (file: string) => file.slice(0, -EXTENSION.length);
		const like = nearest(stem(name), names.map(stem));
		const near = like && `${like}${EXTENSION}`;
		return refuse({
			code: 'no_such_file',
			at: 'file',
			message: names.length > 0 ? `There is no file ${name}.` : `There is no file ${name}, and no other circuit.`,
			...(names.length > 0 ? { valid: names.slice(0, 40) } : {}),
			...(near ? { did_you_mean: near } : {})
		});
	}

	/**
	 * Write what `make` returns, given what is there now. `revision` is the one
	 * the caller last saw, or undefined for a file it believes is new. Nothing is
	 * written when they do not match, or when `make` throws.
	 */
	async write(name: string, revision: string | undefined, make: (before: string | null) => string): Promise<Stored> {
		const path = await this.locate(name);
		const key = process.platform === 'linux' ? path : path.toLowerCase();
		const before = this.writes.get(key) ?? Promise.resolve();
		const mine = before.catch(() => {}).then(() => this.replace(name, path, revision, make));
		this.writes.set(key, mine);
		try {
			return await mine;
		} finally {
			if (this.writes.get(key) === mine) this.writes.delete(key);
		}
	}

	private async replace(
		name: string,
		path: string,
		revision: string | undefined,
		make: (before: string | null) => string
	): Promise<Stored> {
		const current = await this.peek(path);
		check(name, current, revision);
		const text = make(current?.text ?? null);
		const bytes = Buffer.from(text, 'utf8');
		if (bytes.length > FILE_LIMIT) refuse(tooLarge(name));
		const written = { text, revision: revisionOf(bytes) };
		if (current?.revision === written.revision) return written;

		const draft = `${path}.${randomBytes(6).toString('hex')}.tmp`;
		try {
			const file = await open(draft, 'wx');
			try {
				await file.writeFile(bytes);
			} finally {
				await file.close();
			}
			// Somebody may have saved it from the app in the meantime.
			check(name, await this.peek(path), revision);
			await replaceFile(draft, path);
		} catch (cause) {
			await rm(draft, { force: true });
			throw cause;
		}
		return written;
	}

	/** What a file holds now, or null when there is none. */
	private async peek(path: string): Promise<Stored | null> {
		let file;
		try {
			file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
		} catch (cause) {
			if (codeOf(cause) === 'ENOENT') return null;
			throw cause;
		}
		try {
			if ((await file.stat()).size > FILE_LIMIT) refuse(tooLarge(relative(this.root, path)));
			const bytes = await file.readFile();
			return { text: bytes.toString('utf8'), revision: revisionOf(bytes) };
		} finally {
			await file.close();
		}
	}

	/** Where a name is on disk. Refused when that is not a circuit file in this folder. */
	private async locate(name: string): Promise<string> {
		const steps = name.split(/[\\/]/);
		const bad = nameRefusal(name, steps);
		if (bad) refuse({ code: 'bad_file_name', at: 'file', message: bad });

		const outside = (): never =>
			refuse({ code: 'outside_folder', at: 'file', message: `${name} leads outside the folder of circuits.` });
		let folder = this.root;
		for (const step of steps.slice(0, -1)) {
			try {
				folder = await realpath(join(folder, step));
			} catch (cause) {
				if (codeOf(cause) !== 'ENOENT') throw cause;
				refuse({ code: 'no_such_folder', at: 'file', message: `There is no folder ${step}. Folders are not created.` });
			}
			const inside = relative(this.root, folder);
			if (isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`)) outside();
		}
		const path = join(folder, steps.at(-1)!);
		const found = await lstat(path).catch((cause) => {
			if (codeOf(cause) === 'ENOENT') return null;
			throw cause;
		});
		if (found?.isSymbolicLink()) outside();
		if (found && !found.isFile()) refuse({ code: 'bad_file_name', at: 'file', message: `${name} is not a file.` });
		return path;
	}
}

function nameRefusal(name: string, steps: readonly string[]): string | null {
	if (name.length > NAME_LIMIT) return `A file name has at most ${NAME_LIMIT} characters.`;
	if (FORBIDDEN.test(name)) return 'A file name cannot have control characters or any of < > : " | ? *.';
	if (steps.some((step) => step === '' || /[. ]$/.test(step) || DEVICE.test(step))) {
		return 'Give the name of a file inside the folder of circuits. Example: "filter.repath".';
	}
	const last = steps.at(-1)!;
	if (!last.endsWith(EXTENSION) || last === EXTENSION) {
		return `A circuit file ends in ${EXTENSION}. Example: "filter${EXTENSION}".`;
	}
	return null;
}

function check(name: string, current: Stored | null, revision: string | undefined): void {
	if (current && revision === undefined) {
		refuse({
			code: 'file_exists',
			at: 'file',
			message: `${name} exists. Read it, and give its revision to replace it. Or use another name.`
		});
	}
	if (!current && revision !== undefined) {
		refuse({ code: 'no_such_file', at: 'file', message: `There is no file ${name}. Leave out revision to create it.` });
	}
	if (current && current.revision !== revision) {
		refuse({
			code: 'stale_revision',
			at: 'revision',
			message: `${name} is not at revision ${revision}. It is at ${current.revision}. Read it again, then make the change.`
		});
	}
}

const tooLarge = (name: string): Fault => ({
	code: 'too_large',
	at: 'file',
	message: `${name} is larger than ${FILE_LIMIT / 1024 / 1024} MB.`
});

/** Rename over a file. Windows refuses while a virus scanner or an indexer has it open, for an instant. */
async function replaceFile(from: string, to: string): Promise<void> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await rename(from, to);
		} catch (cause) {
			if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(cause) ?? '')) throw cause;
			await new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt));
		}
	}
}
