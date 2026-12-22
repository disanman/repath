/**
 * The editor: layers, viewport gestures, the render loop, and the active tool.
 *
 * Rendering is pull-based and lazy. Nothing repaints until something calls
 * `invalidate`, and then only the layers named are redrawn on the next frame.
 * Dragging a marquee touches the overlay alone; the schematic underneath is not
 * re-rasterized at all.
 *
 * Panning and zooming are handled here rather than in a tool, because they must
 * work no matter what the user is in the middle of. What a pointer does to the
 * view and to the tool is kept in `pointers.ts`; this is its owner.
 */

import type { Rect, Vec2 } from './geometry';
import { Painter } from './painter';
import { Pointers } from './pointers';
import { Scene } from './scene';
import { SnapIndex } from './snap';
import { LayeredSurface } from './surface';
import type { Tool, ToolContext } from './tool';
import { Viewport, type ViewportState } from './viewport';

export type RenderFn = (painter: Painter, editor: CanvasEditor) => void;

export interface EditorOptions {
	layers: readonly string[];
	render: Record<string, RenderFn>;
	/** Name of the layer tools draw their feedback on. */
	overlayLayer?: string;
	/** Pick radius in screen pixels. */
	hitTolerance?: number;
	/** The same, for a finger, which cannot land on a pixel. */
	touchTolerance?: number;
	gridSize?: number;
	onViewportChange?: (viewport: Viewport) => void;
}

/**
 * How far past the pick radius a press may be from a pin and still be
 * "on something" for a finger. Matches the reach the tools give a pin.
 */
const TOUCH_REACH = 1.4;

export class CanvasEditor {
	readonly viewport = new Viewport();
	readonly scene = new Scene();
	readonly snap = new SnapIndex();
	readonly surface: LayeredSurface;

	hitTolerance: number;
	touchTolerance: number;
	gridSize: number;

	private container: HTMLElement;
	private options: EditorOptions;
	private painters = new Map<string, Painter>();
	private dirty = new Set<string>();
	private frame: number | null = null;
	private disposed = false;

	/**
	 * Last known pointer position in world units, or null before the pointer has
	 * ever been over the canvas. Paste-at-cursor needs this, and there is no DOM
	 * element to ask.
	 */
	get pointerWorld(): Vec2 | null {
		return this.pointers.world;
	}

	private activeTool: Tool | null = null;
	private pointers: Pointers;

	/** The view as the last fit left it, to tell whether anyone has moved it since. */
	private fitted: ViewportState | null = null;
	/** The surface's size before the latest resize. */
	private lastSize = { width: 0, height: 0 };

	constructor(container: HTMLElement, options: EditorOptions) {
		this.container = container;
		this.options = options;
		this.hitTolerance = options.hitTolerance ?? 7;
		this.touchTolerance = options.touchTolerance ?? 14;
		this.gridSize = options.gridSize ?? 10;

		this.surface = new LayeredSurface(container, options.layers);
		for (const name of options.layers) {
			this.painters.set(name, new Painter(this.surface.context(name), this.viewport));
		}
		this.lastSize = this.surface.size;
		this.surface.onResize = () => {
			const size = this.surface.size;
			this.fitted = this.viewport.resized(this.lastSize, size, this.fitted, () => {
				const bounds = this.scene.bounds();
				if (bounds) this.viewport.fit(bounds, size, ...this.fitArgs);
			});
			this.lastSize = size;
			this.afterViewportChange();
			// Now, not on the next frame. Resizing a canvas clears it, and the
			// observer reports after layout and before paint: waiting for the next
			// animation frame put a cleared canvas on screen for every frame of a
			// resize, so the drawing vanished for as long as a panel was dragged.
			this.paintNow();
		};

		this.pointers = new Pointers({
			element: container,
			// The viewport pans, pinches and zooms as the pointers ask.
			navigator: this.viewport,
			tool: () => this.activeTool,
			context: () => this.context,
			toWorld: (screen) => this.viewport.toWorld(screen),
			viewChanged: () => this.afterViewportChange(),
			setCursor: (cursor) => this.setCursor(cursor),
			nothingUnder: (world) => this.nothingUnder(world)
		});

		this.invalidateAll();
	}

	// -- tools --------------------------------------------------------------

	get tool(): Tool | null {
		return this.activeTool;
	}

	setTool(tool: Tool | null): void {
		if (this.activeTool === tool) return;
		this.activeTool?.deactivate?.(this.context);
		this.activeTool = tool;
		this.activeTool?.activate?.(this.context);
		this.setCursor(tool?.cursor ?? null);
		this.invalidate(this.overlay);
	}

	private get overlay(): string {
		return this.options.overlayLayer ?? this.options.layers[this.options.layers.length - 1];
	}

	get context(): ToolContext {
		return {
			viewport: this.viewport,
			scene: this.scene,
			snap: this.snap,
			size: this.surface.size,
			unit: this.viewport.pixel,
			tolerance: this.pickRadius * this.viewport.pixel,
			gridSize: this.gridSize,
			invalidate: (...layers: string[]) => this.invalidate(...layers),
			setCursor: (cursor) => this.setCursor(cursor)
		};
	}

	setCursor(cursor: string | null): void {
		this.container.style.cursor = cursor ?? 'default';
	}

	/** Pick radius in screen pixels for whatever is doing the pointing. */
	private get pickRadius(): number {
		return this.pointers.touching ? this.touchTolerance : this.hitTolerance;
	}

	// -- rendering ----------------------------------------------------------

	invalidate(...layers: string[]): void {
		if (this.disposed) return;
		const names = layers.length > 0 ? layers : this.options.layers;
		for (const name of names) this.dirty.add(name);
		this.schedule();
	}

	invalidateAll(): void {
		this.invalidate(...this.options.layers);
	}

	private schedule(): void {
		if (this.frame !== null || this.dirty.size === 0) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = null;
			this.paint();
		});
	}

	/** Paint whatever is waiting, at once, instead of on the next frame. */
	private paintNow(): void {
		if (this.frame !== null) {
			cancelAnimationFrame(this.frame);
			this.frame = null;
		}
		this.paint();
	}

	private paint(): void {
		if (this.disposed || this.surface.width === 0) return;
		const layers = [...this.dirty];
		this.dirty.clear();

		for (const name of layers) {
			const painter = this.painters.get(name);
			if (!painter) continue;
			painter.begin(this.surface.dpr);
			this.options.render[name]?.(painter, this);
			if (name === this.overlay) {
				this.activeTool?.drawOverlay?.(painter, this.context);
			}
		}
	}

	/** World region currently visible, for culling. */
	get visibleBounds(): Rect {
		return this.viewport.visibleBounds(this.surface.size);
	}

	// -- viewport -----------------------------------------------------------

	/** What the last fit was asked for, so a resize can ask for it again. */
	private fitArgs: [number, number] = [60, 1];

	fit(padding = 60, ceiling = 1): void {
		const bounds = this.scene.bounds();
		if (!bounds) return;
		this.viewport.fit(bounds, this.surface.size, padding, ceiling);
		this.fitArgs = [padding, ceiling];
		this.afterViewportChange();
		this.fitted = this.viewport.snapshot();
	}

	centreOn(world: Vec2): void {
		this.viewport.centreOn(world, this.surface.size);
		this.afterViewportChange();
	}

	private afterViewportChange(): void {
		this.options.onViewportChange?.(this.viewport);
		this.invalidateAll();
	}

	// -- input --------------------------------------------------------------

	/** Whether a press here lands on nothing a tool would want to hold. */
	private nothingUnder(world: Vec2): boolean {
		const tolerance = this.pickRadius * this.viewport.pixel;
		if (this.scene.top(world, tolerance)) return false;
		return this.snap.nearestPoint(world, tolerance * TOUCH_REACH) === null;
	}

	/** Wire this to a keydown listener. Returns true if the tool consumed it. */
	handleKeyDown(event: KeyboardEvent): boolean {
		return this.activeTool?.keyDown?.(event, this.context) === true;
	}

	// -- lifecycle ----------------------------------------------------------

	destroy(): void {
		this.disposed = true;
		if (this.frame !== null) cancelAnimationFrame(this.frame);
		this.frame = null;
		this.activeTool?.deactivate?.(this.context);
		this.activeTool = null;

		this.pointers.dispose();

		this.surface.destroy();
		this.painters.clear();
	}
}
