/**
 * What is slow to make and the same each time, kept between sessions.
 *
 * It goes in the cache folder the system gives this user, never beside the
 * circuits. All of it can be deleted at any moment. What cannot be read or
 * written is made again, and nobody is told: a cache is only for speed.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const HASH_BYTES = 32;
const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest();

function folder(): string {
	const { LOCALAPPDATA, XDG_CACHE_HOME } = process.env;
	const given = process.platform === 'win32' ? LOCALAPPDATA : process.platform === 'darwin' ? undefined : XDG_CACHE_HOME;
	const own = process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches') : join(homedir(), '.cache');
	return join(given && isAbsolute(given) ? given : own, 'repath');
}

/**
 * A map whose entries outlast the program. `version` names what made them:
 * entries of another version are never read, and go when a new one is kept.
 */
export class Kept extends Map<string, Uint8Array> {
	constructor(
		private readonly kind: string,
		private readonly version: string
	) {
		super();
	}

	override get(key: string): Uint8Array | undefined {
		const known = super.get(key);
		if (known) return known;
		try {
			const file = readFileSync(join(folder(), this.nameOf(key)));
			const bytes = new Uint8Array(file.subarray(HASH_BYTES));
			// One cut short by a full disk would fail far from here, and look like a fault of the sketch.
			if (!hashOf(bytes).equals(file.subarray(0, HASH_BYTES))) return undefined;
			super.set(key, bytes);
			return bytes;
		} catch {
			return undefined;
		}
	}

	override set(key: string, bytes: Uint8Array): this {
		super.set(key, bytes);
		const at = folder();
		const draft = join(at, `.${this.nameOf(key)}.${process.pid}`);
		try {
			mkdirSync(at, { recursive: true, mode: 0o700 });
			writeFileSync(draft, Buffer.concat([hashOf(bytes), bytes]), { mode: 0o600 });
			renameSync(draft, join(at, this.nameOf(key)));
			for (const name of readdirSync(at)) {
				if (name.startsWith(`${this.kind}-`) && !name.startsWith(`${this.kind}-${this.version}-`)) rmSync(join(at, name));
			}
		} catch {
			try {
				rmSync(draft, { force: true });
			} catch {
				// Where the folder cannot be, there is no draft in it either.
			}
		}
		return this;
	}

	private nameOf = (key: string) => `${this.kind}-${this.version}-${key.replace(/[^A-Za-z0-9]+/g, '-')}`;
}
