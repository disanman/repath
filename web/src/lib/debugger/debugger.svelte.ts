// The debugger: breakpoints and steps on one side, a stopped chip on the other.
// Loaded the first time somebody opens it on a sketch. See docs/design/debugger.md.

import type { Acquisition, DebugListener } from '../acquire';
import { app } from '../state.svelte';
import { type Copy, type Frame, Program, type StepKind, type Target } from './program';
import type { Snapshot } from './unwind';
import { type Variable, Values } from './values';

/** A sketch as compiled, with what the compiler said about the program. */
export interface Compiled {
	sketch: string;
	firmware: string;
	elf: Uint8Array;
}

/** A chip at rest, as the panel shows it. */
export interface View {
	time: number;
	snapshot: Snapshot;
	/** Whether this is the chip that was stopped, and not one that was going along. */
	stopped: boolean;
	/** Innermost first. Empty while the chip is in the Arduino core between two passes of loop(). */
	frames: Frame[];
	globals: Variable[];
}

export interface Chip {
	id: string;
	compiled: Compiled;
	program: Program;
	values: Values;
	/** The lines to stop at, each with code of its own. */
	breakpoints: number[];
}

/** How long a pause waits for the chip to run an instruction: one that has failed, or sleeps, does not. */
const PATIENCE = 250;

class Debugger implements DebugListener {
	chips = $state.raw<ReadonlyMap<string, Chip>>(new Map());
	/** The chips whose panel shows the debugger and not the editor. */
	open = $state.raw<ReadonlySet<string>>(new Set());
	/** Counted at every rest and every start, for `view` to be worked out again. */
	private turn = $state(0);
	/** The chip the run was stopped for, and the function it was stopped in. */
	private at: { id: string; copy: Copy | null } | null = null;
	/** The step under way. */
	private step: { id: string; targets: Target[] } | null = null;
	private run: Acquisition | null = app.acquiring;
	/** Set while a step starts the run: it has somewhere to go. */
	private stepping = false;
	private waiting: ReturnType<typeof setTimeout> | undefined;

	/** Opens the debugger on a chip's sketch. Throws when the program cannot be read. */
	show(id: string, compiled: Compiled): void {
		const known = this.chips.get(id);
		if (known?.compiled !== compiled) {
			const program = new Program(compiled.elf, compiled.sketch);
			const before = known ? follow(known.compiled.sketch, compiled.sketch, known.breakpoints) : [];
			const breakpoints = [...new Set(before.map((line) => program.breakable(line)).filter((line) => line > 0))];
			const chip = { id, compiled, program, values: new Values(program), breakpoints };
			this.chips = new Map([...this.chips, [id, chip]]);
			if (this.at?.id === id) this.at = null;
			if (this.run) this.arm(this.run, chip);
			this.turn++;
		}
		this.open = new Set([...this.open, id]);
	}

	hide(id: string): void {
		this.open = new Set([...this.open].filter((other) => other !== id));
	}

	/** The name of a chip on the sheet that runs the program debugged, or null. */
	private nameOf(chip: Chip): string | null {
		if (app.depth > 0) return null;
		const instance = app.schematic.instances.find((i) => i.id === chip.id);
		return instance && sameHex(String(instance.params.firmware ?? ''), chip.compiled.firmware) ? instance.name : null;
	}

	/**
	 * Sets a breakpoint on `line` or takes it away. Answers with the line it is on: the
	 * next one with code, or 0 when there is none to stop at.
	 */
	toggle(id: string, line: number): number {
		const chip = this.chips.get(id);
		const on = chip?.program.breakable(line) ?? 0;
		if (!chip || !on) return 0;
		const has = chip.breakpoints.includes(on);
		// Asked for on a line without code, one that is there already stays.
		if (has && on !== line) return on;
		this.setBreakpoints(chip, has ? chip.breakpoints.filter((l) => l !== on) : [...chip.breakpoints, on]);
		return on;
	}

	clear(id: string): void {
		const chip = this.chips.get(id);
		if (chip) this.setBreakpoints(chip, []);
	}

	private setBreakpoints(chip: Chip, breakpoints: number[]): void {
		const next = { ...chip, breakpoints: breakpoints.sort((a, b) => a - b) };
		this.chips = new Map([...this.chips, [chip.id, next]]);
		if (this.run) this.arm(this.run, next);
	}

	private arm(run: Acquisition, chip: Chip): void {
		const name = this.nameOf(chip);
		const stops = chip.breakpoints.flatMap((line) => chip.program.stopsOn(line));
		if (name) run.setBreakpoints(name, Uint16Array.from(new Set(stops.map((stop) => stop.address / 2))));
	}

	// -- What the runs say ---------------------------------------------------

	begin(run: Acquisition): void {
		this.run = run;
		this.at = this.step = null;
		for (const chip of this.chips.values()) this.arm(run, chip);
		this.turn++;
	}

	/** A line of a function called from the line it is stopped on can start at the same instruction. */
	stays(): boolean {
		if (this.stepping) return false;
		const chip = this.at && this.chips.get(this.at.id);
		const frames = chip ? (this.view(chip.id)?.frames ?? []) : [];
		const shown = frames[0]?.copy;
		if (chip && shown) {
			const stops = chip.breakpoints.flatMap((line) => chip.program.stopsOn(line));
			const deeper = stops.filter((s) => s.address === frames[0].activation.pc && inlinedIn(s.copy, shown));
			const next = chip.program.shown(frames[0].activation.pc, deeper.map((s) => s.copy));
			if (next) {
				this.at = { id: chip.id, copy: next };
				this.turn++;
				return true;
			}
		}
		this.leave();
		return false;
	}

	private leave(): void {
		this.at = null;
		this.turn++;
	}

	rest(): void {
		clearTimeout(this.waiting);
		const run = this.run;
		if (!run) return;
		const step = this.step;
		this.step = null;
		if (run.halted) {
			for (const chip of this.chips.values()) {
				const name = this.nameOf(chip);
				const snapshot = name ? run.mcuSnapshot(name) : null;
				if (!snapshot?.stopped) continue;
				const pc = snapshot.pc * 2;
				const stops = chip.breakpoints.flatMap((line) => chip.program.stopsOn(line)).filter((s) => s.address === pc);
				const ends = step?.id === chip.id ? step.targets.filter((t) => t.address === pc) : [];
				this.at = { id: chip.id, copy: chip.program.shown(pc, [...stops, ...ends].map((s) => s.copy)) };
				this.reveal(chip.id);
				break;
			}
		} else if (step) {
			// Stopped by hand on the way.
			const chip = this.chips.get(step.id);
			const name = chip && this.nameOf(chip);
			if (name) run.setStep(name, null);
		}
		this.turn++;
	}

	end(): void {
		clearTimeout(this.waiting);
		this.run = this.at = this.step = null;
		this.turn++;
	}

	/** Puts the chip that stopped in front of whoever is looking. */
	private reveal(id: string): void {
		this.open = new Set([...this.open, id]);
		if (app.selection.length !== 1 || app.selection[0] !== id) app.selection = [id];
		this.stops++;
	}

	/** Counted at every stop, for the page to bring the panel out where it is put away. */
	stops = $state(0);

	// -- What the panel asks -------------------------------------------------

	/** The chip where the run is at rest, or null while it goes and before it starts. */
	view(id: string): View | null {
		void this.turn;
		const chip = this.chips.get(id);
		if (!chip || !this.run || app.playing) return null;
		const name = this.nameOf(chip);
		const snapshot = name ? this.run.mcuSnapshot(name) : null;
		if (!snapshot) return null;
		const stopped = this.at?.id === id;
		const frames = chip.program.stack(snapshot, stopped ? this.at!.copy : null);
		return { time: snapshot.time, snapshot, stopped, frames, globals: chip.values.globals(snapshot, frames) };
	}

	/** The line of the program the run is stopped at, for a word on it outside the panel. */
	get line(): number {
		void this.turn;
		return (this.at && this.view(this.at.id)?.frames.find((f) => f.line)?.line) || 0;
	}

	/** Goes on to the end of a step from where the chip is. */
	go(id: string, kind: StepKind): void {
		const chip = this.chips.get(id);
		const name = chip && this.nameOf(chip);
		const view = this.view(id);
		if (!chip || !name || !view || !this.run) return;
		const next = chip.program.step(kind, view.snapshot, view.frames);
		if (!Array.isArray(next)) {
			this.at = { id, copy: next };
			this.turn++;
			return;
		}
		this.send(name, id, next, false);
	}

	/** Stops the run at the chip's next instruction. */
	pause(id: string): void {
		const chip = this.chips.get(id);
		const name = chip && this.nameOf(chip);
		if (!chip || !name || !this.run || !app.playing) return;
		this.send(name, id, chip.program.anywhere(), true);
		clearTimeout(this.waiting);
		this.waiting = setTimeout(() => app.playing && app.stop(), PATIENCE);
	}

	private send(name: string, id: string, targets: Target[], interrupts: boolean): void {
		this.step = { id, targets };
		this.run!.setStep(name, Uint16Array.from(targets.flatMap((t) => [t.address / 2, t.floor])), interrupts);
		if (app.playing) return;
		this.leave();
		this.stepping = true;
		app.togglePlay();
		this.stepping = false;
	}
}

/** HEX text as it compares: objcopy ends lines with CRLF, a pasted copy may not. */
export const sameHex = (one: string, other: string) =>
	one === other || one.replace(/\r\n?/g, '\n').trim() === other.replace(/\r\n?/g, '\n').trim();

const inlinedIn = (copy: Copy, outer: Copy): boolean =>
	copy.parent !== null && (copy.parent === outer || inlinedIn(copy.parent, outer));

/** Where lines of a text are once it has been edited: those before and after the change are the same. */
function follow(before: string, after: string, lines: number[]): number[] {
	const [old, now] = [before.split('\n'), after.split('\n')];
	let head = 0;
	while (head < old.length && head < now.length && old[head] === now[head]) head++;
	let tail = 0;
	while (tail < Math.min(old.length, now.length) - head && old.at(-1 - tail) === now.at(-1 - tail)) tail++;
	return lines.flatMap((line) => {
		if (line <= head) return [line];
		if (line > old.length - tail) return [line + now.length - old.length];
		// In the part that changed: kept if the line is still there as it was.
		const again = now.indexOf(old[line - 1], head);
		return old[line - 1].trim() && again >= 0 && again < now.length - tail ? [again + 1] : [];
	});
}

export const sketches = new Debugger();
app.debugger = sketches;
