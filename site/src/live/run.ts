/**
 * The run of the page's circuit: the engine, a hand on the switch and a hand on
 * the resistor.
 *
 * What the app's state does for its editor, for one circuit that is never
 * edited: compile, acquire, and turn a press or a new value into something the
 * engine takes at the instant the run has reached. Everything it calls is the
 * app's own.
 */

import { Acquisition } from '$lib/acquire';
import type { Capture } from '$lib/capture';
import { ensureEngine, type TransientRun } from '$lib/engine';
import { liveChanges } from '$lib/retune';
import { contactControlFrom, keptOperations } from '$lib/schematic/contacts';
import type { Instance, Schematic } from '$lib/schematic/model';
import { pinKey } from '$lib/schematic/nets';
import { analogSignalName, compileSchematic, type CompileResult } from '$lib/schematic/netlist';

/** Two milliseconds of the circuit to a second on the page. */
export const SLOWED = 500;
/** The coarsest step: a hundred samples to a period of the ring. */
const MAX_STEP = 3e-6;
/** The shortest press, in circuit time: the ring is over, and the sketch has made up its mind. */
export const PRESS = 2.4e-3;
/** How long the contact rests before it is pressed again. */
const PAUSE = 0.5e-3;
/**
 * How long the run goes on after the last thing anybody did to it. By then the
 * ring is over and the Uno has said its count; what is left is a circuit at
 * rest, and solving it again every frame would warm a phone for nothing.
 */
const REST = 5e-3;

export interface Press {
	/** When the contact closed, and when it opened: null while it is held. */
	down: number;
	up: number | null;
}

export class PageRun {
	schematic: Schematic;
	compiled: CompileResult;
	readonly presses: Press[] = [];
	/** Edges the counter has counted since the run began. */
	counted = 0;
	/** Simulated times of the counted edges, newest last. */
	readonly edges: number[] = [];
	/** Edges counted since the newest press. */
	get sinceLast(): number {
		const down = this.presses[this.presses.length - 1]?.down ?? Infinity;
		return this.edges.filter((edge) => edge >= down).length;
	}

	/** What the Uno has written to its serial port. */
	serial = '';
	fault: string | null = null;
	error: string | null = null;
	/** Told after each piece of the run, and after anything that changes what is shown. */
	onChange: () => void = () => {};
	/** Solver steps taken since the page opened, over every run. */
	private stepsBefore = 0;

	private acquisition: Acquisition | null = null;
	private netlist: unknown = null;
	private flips: number[] = [];
	private heard = 0;
	private held = false;
	private wanted: number | null = null;
	/** A press that came while the last one was still being held for its ring. */
	private again: number | null = null;
	private restAt = Infinity;
	private awake = true;
	private gate = -1;
	private outIndex = -1;
	private coil = -1;

	constructor(
		schematic: Schematic,
		private readonly speed: () => number
	) {
		this.schematic = schematic;
		this.compiled = compileSchematic(schematic);
	}

	async start(): Promise<void> {
		await ensureEngine();
		// Compiling the engine and starting it are each long enough to be a task of their own.
		await new Promise((resolve) => setTimeout(resolve));
		this.begin();
	}

	get capture(): Capture | null {
		return this.acquisition?.capture ?? null;
	}

	get result(): TransientRun | null {
		return this.acquisition?.capture.run() ?? null;
	}

	get time(): number {
		return this.acquisition?.capture.now ?? 0;
	}

	get running(): boolean {
		return this.acquisition?.sweeping ?? false;
	}

	get pressed(): boolean {
		return this.flips.length % 2 === 1;
	}

	get steps(): number {
		return this.stepsBefore + (this.result?.stats.accepted_steps ?? 0);
	}

	/** Volts on the ringing node, and amperes in the coil: what the trace is drawn from. */
	get ring(): { time: Float64Array; volts: Float64Array; amps: Float64Array } | null {
		const run = this.result;
		if (!run || this.outIndex < 0 || this.coil < 0) return null;
		return { time: run.time, volts: run.signalsByIndex[this.outIndex], amps: run.currents[this.coil] };
	}

	part(name: string): Instance {
		return this.schematic.instances.find((i) => i.name === name)!;
	}

	/** The switch's operations, for the drawing of its blade. */
	get operations(): readonly number[] {
		return this.flips;
	}

	private netOf(name: string, pin: string): number | undefined {
		return this.compiled.connectivity.netOfPin.get(pinKey(this.part(name).id, pin));
	}

	private begin(): void {
		if (!this.compiled.netlist) {
			this.error = this.compiled.errors.join(' ');
			this.onChange();
			return;
		}
		this.stepsBefore = this.steps;
		this.acquisition?.close();
		this.netlist = this.compiled.netlist;
		const acquisition = new Acquisition(this.netlist, MAX_STEP, {
			onChunk: () => this.absorb(),
			onError: (message) => {
				this.error = message;
				this.onChange();
			},
			rate: () => this.speed() / SLOWED
		});
		this.acquisition = acquisition;
		this.flips = [];
		this.heard = 0;
		this.held = false;
		this.wanted = null;
		this.again = null;
		this.presses.length = 0;
		this.edges.length = 0;
		this.counted = 0;
		this.serial = '';
		this.fault = null;
		const run = acquisition.capture.run();
		const { names } = this.compiled;
		this.outIndex = run.unknownNames.indexOf(analogSignalName(names.get(this.netOf('C1', 'a')!)) ?? '');
		this.coil = run.elementNames.indexOf('L1');
		this.gate = run.netNames.indexOf(names.get(this.netOf('U1', 'y')!)?.digital ?? '');
		this.restAt = this.time + REST;
		if (this.awake) acquisition.start();
		this.onChange();
	}

	/** Another program, or anything else that makes it another circuit: a new run, from zero. */
	replace(schematic: Schematic): void {
		this.schematic = schematic;
		this.compiled = compileSchematic(schematic);
		if (this.acquisition) this.begin();
	}

	/** The same circuit, drawn elsewhere: the run is not touched. */
	redraw(schematic: Schematic): void {
		this.schematic = schematic;
		this.compiled = compileSchematic(schematic);
		this.onChange();
	}

	/** Let it run, or hold it where it is: nobody is looking. */
	wake(on: boolean): void {
		this.awake = on;
		if (!on) this.acquisition?.stop();
		else if (this.time < this.restAt) this.acquisition?.start();
	}

	private stir(): void {
		this.restAt = this.time + REST;
		if (this.awake) this.acquisition?.start();
	}

	press(): void {
		const acquisition = this.acquisition;
		if (!acquisition || this.held) return;
		this.held = true;
		if (this.pressed) {
			// Let go of the last one now, and press again once the contact has been open.
			this.wanted = acquisition.time;
			this.again = acquisition.time + PAUSE;
		} else if (this.again === null) {
			this.close();
		}
		this.stir();
		this.onChange();
	}

	private close(): void {
		const at = this.acquisition!.time;
		this.flip(at);
		this.presses.push({ down: at, up: null });
	}

	/** Let go. A press shorter than the ring is held to the end of it, so a tap shows the whole of it. */
	release(): void {
		if (!this.held) return;
		this.held = false;
		const last = this.presses[this.presses.length - 1];
		if (!last || !this.pressed || this.again !== null) return;
		this.wanted = Math.max(this.acquisition?.time ?? 0, last.down + PRESS);
		this.stir();
	}

	private flip(at: number): void {
		const acquisition = this.acquisition;
		if (!acquisition) return;
		const s1 = this.part('S1');
		this.flips = keptOperations(s1, [...this.flips, at], acquisition.capture.earliest);
		acquisition.setWaveform(`${s1.name}__actuator`, {
			type: 'pwl',
			points: contactControlFrom(s1, this.flips, acquisition.time)
		});
	}

	/** Turn R1. The run takes the new value where it has got to. */
	turn(ohms: number): void {
		this.part('R1').params.resistance = ohms;
		this.compiled = compileSchematic(this.schematic);
		const next = this.compiled.netlist;
		if (this.acquisition && next) {
			for (const { element, change } of liveChanges(this.netlist, next) ?? []) this.acquisition.retune(element, change);
			this.netlist = next;
			this.stir();
		}
		this.onChange();
	}

	private absorb(): void {
		const acquisition = this.acquisition;
		if (!acquisition) return;
		const { capture } = acquisition;
		const now = capture.now;
		if (this.wanted !== null && now >= this.wanted) {
			this.wanted = null;
			this.flip(now);
			const last = this.presses[this.presses.length - 1];
			if (last) last.up = now;
		}
		if (this.again !== null && now >= this.again) {
			this.again = null;
			this.close();
			if (!this.held) this.wanted = now + PRESS;
		}
		// The 7490 counts on the falling edge of what the gate says.
		const since = this.edges[this.edges.length - 1] ?? 0;
		for (const { time, state } of capture.digital[this.gate] ?? []) {
			if (time <= since || time <= 0 || state !== 'low') continue;
			this.edges.push(time);
			this.counted++;
		}
		if (this.edges.length > 400) this.edges.splice(0, 200);

		const uno = acquisition.mcuState('U2', this.heard);
		if (uno) {
			this.heard = uno.sent;
			this.fault = uno.fault?.message ?? null;
			for (const { byte } of uno.serial) this.serial += String.fromCharCode(byte);
			if (this.serial.length > 4000) this.serial = this.serial.slice(-2000);
		}
		if (now >= this.restAt && !this.pressed && !this.held && this.again === null) acquisition.stop();
		this.onChange();
	}
}
