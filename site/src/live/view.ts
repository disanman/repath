/** One circuit in a box of its own: drawn to fit, by the app's drawing code, and run in real time if it is asked to. */

import { Acquisition } from '$lib/acquire';
import { Painter } from '$lib/canvas/painter';
import { Viewport } from '$lib/canvas/viewport';
import { rectFromBounds, type Rect } from '$lib/canvas/geometry';
import { drawSchematic, readTheme, type Theme } from '$lib/schematic/draw';
import { drawDynamic } from '$lib/schematic/dynamic';
import type { Schematic } from '$lib/schematic/model';
import { junctionDots } from '$lib/schematic/nets';
import { compileSchematic } from '$lib/schematic/netlist';
import { instanceBounds, wireBounds } from '$lib/schematic/scene';
import { ensureEngine } from '$lib/engine';
import { Moving, NO_COLOURS, NOTHING } from './moving';

/** Room for names and values, which stand outside a part's box, in drawing units. */
const MARGIN = 44;
/** A circuit of three parts is not blown up to fill the box. */
const CLOSEST = 1.7;
/** Between one part and the next as they land, in milliseconds. */
const APART = 90;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class CircuitView {
	private readonly theme: Theme;
	private readonly still: Painter;
	private readonly live: Painter;
	private schematic: Schematic | null = null;
	private compiled: ReturnType<typeof compileSchematic> | null = null;
	private junctions: ReturnType<typeof junctionDots> = [];
	private area: Rect = { x: 0, y: 0, w: 1, h: 1 };
	private shown = 0;
	private acquisition: Acquisition | null = null;
	private moving: Moving | null = null;
	private awake = true;
	private turn = 0;

	constructor(
		private readonly host: HTMLElement,
		private readonly dots: boolean
	) {
		this.theme = readTheme(host);
		const layer = () => {
			const canvas = document.createElement('canvas');
			host.append(canvas);
			return new Painter(canvas.getContext('2d')!, new Viewport());
		};
		this.still = layer();
		this.live = layer();
		new ResizeObserver(() => this.fit()).observe(host);
	}

	/** Show a circuit. With `landing`, the parts that were not there before come one at a time. */
	async show(schematic: Schematic, landing = false): Promise<void> {
		const turn = ++this.turn;
		this.stop();
		const before = new Set(landing ? this.schematic?.instances.map((i) => i.name) : []);
		const fresh = schematic.instances.filter((i) => !before.has(i.name));
		this.schematic = {
			...schematic,
			instances: [...schematic.instances.filter((i) => before.has(i.name)), ...fresh]
		};
		this.compiled = compileSchematic(this.schematic);
		this.junctions = junctionDots(this.schematic);
		this.shown = landing ? this.schematic.instances.length - fresh.length : Infinity;
		this.area = around(this.schematic);
		this.fit();
		while (this.shown < this.schematic.instances.length) {
			await wait(APART);
			if (turn !== this.turn) return;
			this.shown++;
			this.paint();
		}
		this.shown = Infinity;
		this.paint();
	}

	clear(): void {
		this.turn++;
		this.stop();
		this.schematic = null;
		this.still.begin(1);
	}

	/** Run what is shown, a second of it to a second. `window` is how much of it the app would show. */
	async run(window: number): Promise<void> {
		const { turn } = this;
		await ensureEngine();
		if (turn !== this.turn || this.acquisition || !this.compiled?.netlist) return;
		this.moving = new Moving(this.theme, window, 1);
		this.moving.dots = this.dots;
		this.acquisition = new Acquisition(this.compiled.netlist, window / 200, {
			onChunk: () => this.frame(),
			onError: () => this.stop(),
			rate: () => 1
		});
		if (this.awake) this.acquisition.start();
	}

	wake(on: boolean): void {
		if (on === this.awake) return;
		this.awake = on;
		if (on) this.acquisition?.start();
		else this.acquisition?.stop();
	}

	private stop(): void {
		this.acquisition?.close();
		this.acquisition = null;
		this.live.begin(1);
	}

	private fit(): void {
		const { width, height } = this.host.getBoundingClientRect();
		if (!width || !height || !this.schematic) return;
		const { area } = this;
		const scale = Math.min(width / area.w, height / area.h, CLOSEST);
		for (const { ctx, viewport } of [this.still, this.live]) {
			ctx.canvas.width = Math.round(width * this.ratio);
			ctx.canvas.height = Math.round(height * this.ratio);
			viewport.restore({
				x: width / 2 - (area.x + area.w / 2) * scale,
				y: height / 2 - (area.y + area.h / 2) * scale,
				scale
			});
		}
		this.paint();
		this.frame();
	}

	private get ratio(): number {
		return Math.min(window.devicePixelRatio || 1, 2);
	}

	private paint(): void {
		const { schematic, compiled, still } = this;
		if (!schematic || !compiled) return;
		const whole = this.shown >= schematic.instances.length;
		still.begin(this.ratio);
		drawSchematic(
			still,
			{
				// The wires come last: they are repath's, and are drawn once the parts are known.
				schematic: whole ? schematic : { ...schematic, instances: schematic.instances.slice(0, this.shown), wires: [] },
				theme: this.theme,
				selection: NOTHING,
				hoverNet: null,
				netOfPoint: compiled.connectivity.netOfPoint,
				probeColours: NO_COLOURS,
				switchStates: SHUT,
				junctions: whole ? this.junctions : []
			},
			this.area
		);
	}

	private frame(): void {
		const { schematic, compiled, acquisition, moving, junctions } = this;
		if (!schematic || !compiled || !acquisition || !moving) return;
		const { capture } = acquisition;
		const running = acquisition.sweeping;
		const view = moving.at({ schematic, compiled, junctions, running }, capture.run(), capture.now);
		this.live.begin(this.ratio);
		drawDynamic(this.live, view, this.area);
	}
}

const SHUT: ReadonlyMap<string, boolean> = new Map();

/** All of a drawing, and the room it needs. */
export function around(schematic: Schematic): Rect {
	const boxes = [...schematic.instances.map(instanceBounds), ...schematic.wires.map(wireBounds)];
	return rectFromBounds(
		Math.min(...boxes.map((b) => b.x)) - MARGIN,
		Math.min(...boxes.map((b) => b.y)) - MARGIN,
		Math.max(...boxes.map((b) => b.x + b.w)) + MARGIN,
		Math.max(...boxes.map((b) => b.y + b.h)) + MARGIN
	);
}
