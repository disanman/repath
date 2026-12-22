/**
 * Building on the 3D board: the second owner of the canvas pointers, beside
 * the flat editor.
 *
 * It decides what a press belongs to (the tool, or the camera), reads every
 * event in the table on the plane the gesture holds (see `hands.ts`), gives
 * the board's own tools the pick the camera sees, and turns pans, orbits,
 * wheel turns and pinches into moves of the rig. The tools are the flat
 * view's, unchanged: what a drop, a move, a bend or a refusal is does not
 * have a second implementation.
 *
 * No GPU and no DOM beyond the element it listens on, so it is driven with
 * fake pointer events in a test, as the flat editor is.
 */

import { Scene, SnapIndex, Viewport, type Tool, type ToolContext, type Vec2 } from '../../canvas';
import { Pointers, type Claim, type Navigator, type Pair, type PointerOwner } from '../../canvas/pointers';
import type { Pick } from '../edit';
import { PITCH } from '../board';
import type { Hovered } from '../hover';
import { holeKey } from '../lower';
import { holeAt } from '../table';
import type { BoardTool, PointAt } from '../tools';
import { OrbitRig, planeHit, unitAt } from './camera';
import { heldHeight, readAt } from './hands';
import { beginTouch, stepTouch, type TouchGesture } from './touch';
import { holeUnder } from './look';
import { pickRay, reachAt, type Picked, type PickInput } from './pick';

/** Radians of orbit for a pixel of drag. */
export const ORBIT_RATE = 0.008;
/** How much nearer one unit of the wheel goes, as a power of e; a pinch on a trackpad arrives finer, so it is faster. */
export const WHEEL_RATE = 0.0015;
export const PINCH_RATE = 0.01;
/** The turn of the rig for a turn of the fingers: what is under them goes with them. */
const TWIST = 1;

/** Pixels a hand reaches for a leg's end, a jumper's end or a bend: a finger cannot land on a pixel. */
const MOUSE_REACH = 6;
const FINGER_REACH = 14;

/** What the editor needs of the page. */
export interface Editor3DHost {
	/** The element pointers are heard on. */
	element: HTMLElement;
	rig: OrbitRig;
	/** The board as it is drawn now, with its scene; null with none. */
	input(): PickInput | null;
	/** What is under the pointer, for the readout: a hole by holder and name, its net, and where on screen. */
	hover(hovered: Hovered | null): void;
	/** The net a hole is on, by `holeKey`. */
	netOf(key: string): number | null;
	/** Whether the jumper tool is in hand: a hole is then where a press starts a jumper, whatever is in front of it. */
	wiring(): boolean;
	/** Whether a part from the palette is in hand: a press is then a drop, and takes hold of nothing. */
	placing(): boolean;
	/** The camera has moved. */
	moved(): void;
	/** What a tool previews has changed. */
	previewed(): void;
	setCursor(cursor: string | null): void;
}

export class Editor3D {
	readonly pointers: Pointers;
	private readonly host: Editor3DHost;
	private readonly rig: OrbitRig;
	private tool: BoardTool | null = null;

	/** The height of the plane the gesture in flight is read on; null where it wants a place. */
	private plane: number | null = null;
	/** The height of the plane a pan holds: what was pressed on, so it stays under the pointer. */
	private grip = 0;
	/** How far from the eye what the pointer is on is: what a tolerance in pixels is there. */
	private depth = 1000;
	/** Where the pointer was last read: kept for a ray that runs away from what it is read on. */
	private last: { point: Vec2; height: number } = { point: { x: 0, y: 0 }, height: 0 };

	private readonly viewport = new Viewport();
	private readonly scene = new Scene();
	private readonly snap = new SnapIndex();

	constructor(host: Editor3DHost) {
		this.host = host;
		this.rig = host.rig;
		this.pointers = new Pointers(this.owner());
	}

	dispose(): void {
		this.pointers.dispose();
		this.tool?.deactivate?.(this.context());
	}

	/** The tool in hand: the board's own, or the one that drops a part. */
	setTool(tool: BoardTool | null): void {
		if (this.tool === tool) return;
		this.tool?.deactivate?.(this.context());
		this.tool = tool;
		this.tool?.activate?.(this.context());
		this.host.setCursor(tool?.cursor ?? null);
		this.host.previewed();
	}

	get current(): BoardTool | null {
		return this.tool;
	}

	/** Where the pointer is read now: the table point, and how high the plane under it is. */
	get pointerAt(): { point: Vec2; height: number } {
		return this.last;
	}

	/** Whether a tool holds a gesture: the camera keeps still. */
	get holding(): boolean {
		return this.pointers.holding;
	}

	/** A key, to the tool first. True when it took it. */
	keyDown(event: KeyboardEvent): boolean {
		return this.tool?.keyDown?.(event, this.context()) === true;
	}

	/** What is under a point of the view, as the camera sees it. */
	pick(screen: Vec2): Picked | null {
		const input = this.host.input();
		if (!input) return null;
		return pickRay(this.rig.ray(screen), input, reachAt(this.rig.size, this.pointers.touching ? FINGER_REACH : MOUSE_REACH));
	}

	/** What a hand at a screen point is over, for the readout. */
	hoverAt(screen: Vec2): void {
		const input = this.host.input();
		const picked = input && this.pick(screen);
		const hole = input && picked ? holeUnder(picked.pick, input.breadboard, picked.hidden) : null;
		this.host.hover(hole ? { ...hole, net: this.host.netOf(holeKey(hole.on, hole.hole)), screen } : null);
	}

	/** The tool as the pointers are given it: the board's own, and the readout of what is under the pointer. */
	private readonly delegate: Tool = {
		name: 'board-3d',
		pointerDown: (pointer, ctx) => this.tool?.pointerDown?.(pointer, ctx),
		pointerMove: (pointer, ctx) => {
			this.tool?.pointerMove?.(pointer, ctx);
			// Under a gesture the readout is not asked: what is held is the news.
			if (!this.pointers.holding) this.hoverAt(pointer.screen);
		},
		pointerUp: (pointer, ctx) => this.tool?.pointerUp?.(pointer, ctx),
		pointerLeave: (ctx) => {
			this.tool?.pointerLeave?.(ctx);
			this.host.hover(null);
		},
		cancel: (ctx) => this.tool?.cancel?.(ctx),
		keyDown: (event, ctx) => this.tool?.keyDown?.(event, ctx),
		wheel: (wheel, ctx) => this.tool?.wheel?.(wheel, ctx)
	};

	/** What the tools are given with a pointer. */
	context(): ToolContext {
		const unit = unitAt(this.rig.size, this.depth);
		return {
			viewport: this.viewport,
			scene: this.scene,
			snap: this.snap,
			size: this.rig.size,
			unit,
			tolerance: (this.pointers.touching ? FINGER_REACH : MOUSE_REACH) * unit,
			gridSize: PITCH,
			invalidate: () => this.host.previewed(),
			setCursor: (cursor) => this.host.setCursor(cursor)
		};
	}

	/** What the board's tools are given as a source: the table as drawn, and the pick the camera sees. */
	pickFor(at: PointAt): Pick | null {
		return this.pick(at.screen)?.pick ?? null;
	}

	private read(screen: Vec2): { point: Vec2; height: number } {
		const ray = this.rig.ray(screen);
		const input = this.host.input();
		const hit = readAt(ray, this.plane, input);
		if (!hit) return this.last;
		this.depth = hit.distance;
		this.last = { point: hit.point, height: hit.height };
		return this.last;
	}

	private navigator(): Navigator {
		const rig = this.rig;
		/** What two fingers have done so far: whether it is a tilt or a pinch is kept until they lift. */
		let touch: TouchGesture | null = null;
		return {
			panBy: (dx, dy, at) => {
				if (this.pointers.holding) return;
				// Where the pointer is, so what it grabbed stays under it; without, the middle of the view.
				const to = at ?? { x: rig.size.width / 2, y: rig.size.height / 2 };
				rig.pan({ x: to.x - dx, y: to.y - dy }, to, this.grip);
			},
			orbitBy: (dx, dy) => {
				if (this.pointers.holding) return;
				rig.orbit(-dx * ORBIT_RATE, -dy * ORBIT_RATE);
			},
			zoomAt: (anchor, factor) => {
				if (this.pointers.holding) return;
				rig.dolly(1 / factor, planeHit(rig.ray(anchor)) ? anchor : undefined);
			},
			pinch: (before, after) => {
				touch ??= beginTouch(before);
				const moved = stepTouch(touch, after);
				touch = moved.gesture;
				const { step } = moved;
				if (!step) return;
				// Each leaves the table point under the middle where it is, so they add up.
				if (step.pan) rig.pan(step.pan.from, step.pan.to);
				if (step.turn !== 0 || step.tilt !== 0) {
					const held = planeHit(rig.ray(step.about));
					rig.orbit(step.turn * TWIST, -step.tilt * ORBIT_RATE);
					const now = held && rig.project(held);
					if (now) rig.pan({ x: now.x, y: now.y }, step.about);
				}
				if (step.spread !== 1) rig.dolly(1 / step.spread, step.about);
			},
			pinchEnd: () => {
				touch = null;
			}
		};
	}

	/** What a press belongs to. */
	private claim(event: PointerEvent, screen: Vec2): Claim {
		// A new gesture reads on no plane of its own until it has been given one.
		this.plane = null;
		const ray = this.rig.ray(screen);
		this.grip = readAt(ray, null, this.host.input())?.height ?? 0;
		// The middle button, or Alt with the primary one, moves the camera over the table, whatever is under it.
		if (event.button === 1 || (event.button === 0 && event.altKey)) return 'pan';
		// The right button turns it, and so does Ctrl with the primary one, which is how a trackpad makes one.
		// A right press that does not move is a right click, which the tool may want.
		if (event.button === 2) return 'hold-orbit';
		if (event.button === 0 && event.ctrlKey) return 'orbit';
		if (event.button !== 0) return 'tool';

		// A part in hand is dropped where the pointer lands: what is under it is not taken hold of.
		if (this.host.placing()) return 'tool';
		const input = this.host.input();
		// With the jumper tool in hand a hole is where a jumper starts, whatever is in front of it.
		if (input && this.host.wiring()) {
			const landed = readAt(ray, null, input);
			if (landed && holeAt(input.table, input.breadboard, landed.point)) return 'tool';
		}
		const picked = this.pick(screen);
		// A press on something the tool can use is the tool's. On anything else it is the camera's, once it moves.
		if (!picked?.pick) return 'hold';
		this.plane = heldHeight(picked, ray, input!.schematic);
		return 'tool';
	}

	private owner(): PointerOwner {
		return {
			element: this.host.element,
			navigator: this.navigator(),
			tool: () => this.delegate,
			context: () => this.context(),
			toWorld: (screen) => this.read(screen).point,
			viewChanged: () => {
				// What was under the pointer may not be once the view has moved.
				this.host.hover(null);
				this.host.moved();
			},
			setCursor: (cursor) => this.host.setCursor(cursor),
			nothingUnder: () => true,
			claim: (event, screen) => this.claim(event, screen),
			gestureEnded: () => {
				this.plane = null;
				this.grip = 0;
			},
			wheelRate: (event) => (event.ctrlKey ? PINCH_RATE : WHEEL_RATE)
		};
	}
}

