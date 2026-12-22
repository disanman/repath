/**
 * The sheet the page is drawn on.
 *
 * One drawing as long as the page. It is painted on canvases that are part of
 * the document, a band of it each, so the browser scrolls the circuit with the
 * text; one canvas fixed over the window and painted again on every scroll
 * always came a frame late. Only the bands near the window exist, and each is
 * only as wide as what is drawn in it: beside most of the text that is a wire.
 *
 * What is painted, and in what colours, is the app's own drawing code.
 */

import { Painter } from '$lib/canvas/painter';
import { Viewport } from '$lib/canvas/viewport';
import type { Rect } from '$lib/canvas/geometry';
import { createAnimationState, forget } from '$lib/schematic/animate';
import { isActuatedAt } from '$lib/schematic/contacts';
import { drawSchematic, instanceVisible, readTheme, setCurrentTheme, wireVisible, type Theme } from '$lib/schematic/draw';
import { drawDynamic, tick, type DynamicView } from '$lib/schematic/dynamic';
import { prepareFlow, rescale, sampleFlow, sampleIndexAt, type FlowContext } from '$lib/schematic/flow';
import { junctionDots } from '$lib/schematic/nets';
import { instanceBounds } from '$lib/schematic/scene';
import type { Schematic } from '$lib/schematic/model';
import { SLOWED, type PageRun } from './run';

/** How much of the run the dots' speed and the wires' colours are measured against. */
const WINDOW = 6e-3;
/** Room round a part for its name, its value and its glow, in drawing units. */
const REACH = 70;

interface Band {
	index: number;
	element: HTMLElement;
	still: Painter;
	live: Painter;
	/** What of the sheet it covers, in drawing units; null where nothing is drawn. */
	covers: Rect | null;
	dirty: boolean;
	/** Its live layer shows another instant, or nothing: it was out of the window. */
	behind: boolean;
}

export class Sheet {
	private readonly theme: Theme;
	private bands: Band[] = [];
	private height = 600;
	private scale = 1;
	private size = { width: 0, height: 0 };
	private origin = { x: 0, y: 0 };
	private seen = { top: 0, bottom: 0 };
	private junctions: ReturnType<typeof junctionDots> = [];
	private flow: FlowContext | null = null;
	private planned: unknown = null;
	private last: number | null = null;
	private readonly animation = createAnimationState();
	private thrown = new Map<string, boolean>();
	/** Whether the current is drawn moving. */
	moving = true;

	constructor(
		private readonly host: HTMLElement,
		private readonly run: PageRun
	) {
		this.theme = readTheme(host);
		setCurrentTheme(this.theme);
	}

	/** The drawing was laid out again: at another scale, in another place. */
	layOut(scale: number, size: { width: number; height: number }, windowHeight: number, origin = { x: 0, y: 0 }): void {
		this.scale = scale;
		this.size = size;
		this.origin = origin;
		this.height = Math.max(Math.round(windowHeight * 0.6), 360);
		this.junctions = junctionDots(this.run.schematic);
		this.planned = null;
		for (const band of this.bands) band.index = -1;
		this.place();
	}

	/** Which stretch of the sheet is in the window, in pixels from its top. */
	look(top: number, bottom: number): void {
		this.seen = { top, bottom };
		this.place();
		// A run at rest draws no frames, so what scrolls into view has to ask for one.
		if (this.bands.some((band) => band.behind && this.inWindow(band))) this.frame();
	}

	private inWindow(band: Band): boolean {
		const top = band.index * this.height;
		return band.index >= 0 && band.covers !== null && top <= this.seen.bottom && top + this.height >= this.seen.top;
	}

	/** Everything still is painted again: a font arrived, a part changed value. */
	repaint(): void {
		for (const band of this.bands) band.dirty = true;
		this.paintStill();
	}

	private place(): void {
		const first = Math.max(Math.floor(this.seen.top / this.height) - 1, 0);
		const last = Math.min(Math.floor(this.seen.bottom / this.height) + 1, Math.ceil(this.size.height / this.height) - 1);
		const wanted = new Set<number>();
		for (let i = first; i <= last; i++) wanted.add(i);
		const free = this.bands.filter((band) => !wanted.delete(band.index));
		for (const index of wanted) {
			const band = free.shift() ?? this.make();
			this.move(band, index);
		}
		for (const band of free) {
			band.index = -1;
			band.element.hidden = true;
		}
		this.paintStill();
	}

	private make(): Band {
		const element = document.createElement('div');
		element.className = 'band';
		const painter = () => {
			const canvas = document.createElement('canvas');
			element.append(canvas);
			return new Painter(canvas.getContext('2d')!, new Viewport());
		};
		const band: Band = { index: -1, element, still: painter(), live: painter(), covers: null, dirty: true, behind: true };
		this.host.append(element);
		this.bands.push(band);
		return band;
	}

	/** Put a band where it belongs, and cut it to what is drawn there. */
	private move(band: Band, index: number): void {
		band.index = index;
		band.dirty = true;
		band.behind = true;
		const top = index * this.height;
		const slice: Rect = {
			x: -1e5,
			y: (top - this.origin.y) / this.scale,
			w: 2e5,
			h: this.height / this.scale
		};
		band.covers = this.extent(this.run.schematic, slice);
		band.element.hidden = band.covers === null;
		if (!band.covers) return;
		const left = Math.max(Math.floor(band.covers.x * this.scale + this.origin.x), 0);
		const right = Math.min(Math.ceil((band.covers.x + band.covers.w) * this.scale + this.origin.x), this.size.width);
		const width = Math.max(right - left, 1);
		// By transform: bands are reused as the page scrolls, and a new left or top is a layout each time.
		band.element.style.cssText = `transform:translate(${left}px,${top}px);width:${width}px;height:${this.height}px`;
		const dpr = this.ratio;
		for (const painter of [band.still, band.live]) {
			const { canvas } = painter.ctx;
			canvas.width = Math.round(width * dpr);
			canvas.height = Math.round(this.height * dpr);
			painter.viewport.restore({ x: this.origin.x - left, y: this.origin.y - top, scale: this.scale });
		}
	}

	/** More than two pixels to one is not seen on a line two wide, and costs twice what it covers. */
	private get ratio(): number {
		return Math.min(window.devicePixelRatio || 1, 2);
	}

	/** How far across the drawing reaches within a slice of it. */
	private extent(schematic: Schematic, slice: Rect): Rect | null {
		let left = Infinity;
		let right = -Infinity;
		const take = (from: number, to: number) => {
			left = Math.min(left, from);
			right = Math.max(right, to);
		};
		for (const instance of schematic.instances) {
			if (!instanceVisible(instance, slice, REACH)) continue;
			const box = instanceBounds(instance);
			take(box.x - REACH, box.x + box.w + REACH);
		}
		for (const wire of schematic.wires) {
			if (!wireVisible(wire, slice)) continue;
			for (const [i, b] of wire.points.entries()) {
				const a = wire.points[i - 1];
				if (!a || Math.max(a.y, b.y) < slice.y || Math.min(a.y, b.y) > slice.y + slice.h) continue;
				take(Math.min(a.x, b.x) - 8, Math.max(a.x, b.x) + 8);
			}
		}
		return right < left ? null : { x: left, y: slice.y, w: right - left, h: slice.h };
	}

	private paintStill(): void {
		const { schematic, compiled } = this.run;
		for (const band of this.bands) {
			if (!band.dirty || band.index < 0 || !band.covers) continue;
			band.dirty = false;
			band.still.begin(this.ratio);
			drawSchematic(
				band.still,
				{
					schematic,
					theme: this.theme,
					selection: NOTHING,
					hoverNet: null,
					netOfPoint: compiled.connectivity.netOfPoint,
					probeColours: NO_COLOURS,
					switchStates: this.thrown,
					junctions: this.junctions
				},
				band.covers
			);
		}
	}

	/** Show the run where it has got to. Called once a frame, while anything moves. */
	frame(): void {
		const { run } = this;
		const result = run.result;
		const { compiled, schematic } = run;
		if (!result) return;
		if (this.planned !== compiled.connectivity || !this.flow) {
			this.planned = compiled.connectivity;
			this.flow = prepareFlow(schematic, compiled.connectivity, compiled.names, result, undefined, compiled.portFlow);
			forget(this.animation);
			this.last = null;
		}
		const { flow } = this;
		const now = run.time;
		if (this.last !== null && now < this.last) {
			this.last = null;
			forget(this.animation);
		}
		const index = sampleIndexAt(result.time, now);
		const since = this.last === null ? index : sampleIndexAt(result.time, this.last);
		rescale(flow, result, sampleIndexAt(result.time, now - WINDOW), index);

		const s1 = run.part('S1');
		const closed = isActuatedAt(s1, now, run.operations);
		if (this.thrown.get(s1.id) !== closed) {
			this.thrown = new Map([[s1.id, closed]]);
			forget(this.animation);
			this.repaint();
		}

		const view: DynamicView = {
			schematic,
			frame: sampleFlow(flow, result, index, since),
			context: flow,
			animation: this.animation,
			netOfPoint: compiled.connectivity.netOfPoint,
			junctions: this.junctions,
			showVoltage: true,
			showCurrent: this.moving,
			showLight: true,
			showValues: false,
			running: run.running,
			time: now,
			stopTime: WINDOW,
			burnouts: NONE,
			displays: NONE,
			buzzers: NONE,
			servos: NONE,
			ink: this.theme.symbol,
			floating: NO_NETS,
			selection: NOTHING,
			selectionColour: this.theme.selection
		};
		// The dots go by the reader's clock, as in the app.
		tick(view, (now - (this.last ?? now)) * SLOWED);
		this.last = now;
		for (const band of this.bands) {
			band.behind = !this.inWindow(band);
			if (band.behind) continue;
			band.live.begin(this.ratio);
			drawDynamic(band.live, view, band.covers!);
		}
	}
}

const NOTHING: ReadonlySet<string> = new Set();
const NO_NETS: ReadonlySet<number> = new Set();
const NO_COLOURS: ReadonlyMap<number, string> = new Map();
const NONE: ReadonlyMap<string, never> = new Map<string, never>();
