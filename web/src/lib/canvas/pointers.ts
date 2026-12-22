/**
 * What a pointer does to a canvas: the press, the drag and the release a tool
 * is handed, and the pans, pinches and wheel turns that move the view instead.
 *
 * This is the bookkeeping that is hard to get right and easy to get wrong
 * twice, so it is kept in one place and given to each view that has a tool:
 * the drag threshold, the click count, a finger on empty space that is held
 * back until it moves, the second finger that turns a drag into a pinch.
 * Two sets of listeners on one canvas would fight over exactly those cases.
 *
 * What it does not know is how the view is drawn or moved. Its owner says how
 * to turn a screen point into a world one, what is under a press, and gives
 * a navigator to send pans, pinches and wheel turns to. The flat editor's
 * navigator is its `Viewport`; a camera that is not flat has one of its own.
 */

import type { Vec2 } from './geometry';
import type { EditorPointer, EditorWheel, Tool, ToolContext } from './tool';

/** Two points: the two fingers of a pinch, or where they were. */
export type Pair = readonly [Vec2, Vec2];

/** Where pans, pinches and wheel turns go. Everything is in CSS pixels of the screen. */
export interface Navigator {
	/**
	 * Move the view by a screen-space delta. `at` is where the pointer is after
	 * it: a view that is not flat keeps what was under the pointer under it,
	 * and that takes the place and not only the distance.
	 */
	panBy(dx: number, dy: number, at?: Vec2): void;
	/** Turn the view by a screen-space delta: across turns it, up and down tilts it. A flat view has no turn. */
	orbitBy?(dx: number, dy: number): void;
	/** Zoom by a factor above one to magnify, keeping what is under `anchor` under it. */
	zoomAt(anchor: Vec2, factor: number): void;
	/**
	 * Follow two fingers: what was under each stays under it. The fingers are
	 * always in the same order, the one that landed first first, so a view that
	 * turns with them can tell which way they went round.
	 */
	pinch(before: Pair, after: Pair): void;
	/** The two fingers are no longer two: whatever a pinch kept from one move to the next is done with. */
	pinchEnd?(): void;
}

/**
 * What a press belongs to: the tool, or the view. `hold` is a press that is
 * not known yet: it is kept back until it moves, when it pans, or lifts where
 * it landed, when the tool is given the tap it was owed. `hold-orbit` is the
 * same, turning the view where `hold` pans it.
 */
export type Claim = 'tool' | 'pan' | 'orbit' | 'hold' | 'hold-orbit';

/** What the pointers need of the one that owns them. */
export interface PointerOwner {
	/** The element the events are heard on, and the origin of every screen point. */
	readonly element: HTMLElement;
	readonly navigator: Navigator;
	/** The tool in hand; null with none. */
	tool(): Tool | null;
	/** What a tool is given with a pointer, as it is now: the pick radius follows what is pointing. */
	context(): ToolContext;
	/** A screen point in the world. */
	toWorld(screen: Vec2): Vec2;
	/** The view has been moved by the navigator. */
	viewChanged(): void;
	setCursor(cursor: string | null): void;
	/**
	 * Whether a press at a world point lands on nothing a tool would hold. A
	 * finger there is held back. Asked with `touching` already set for this press.
	 */
	nothingUnder(world: Vec2): boolean;
	/**
	 * What a press belongs to, where the owner knows better than the rule a
	 * flat view follows (the middle button or Alt pans; a finger on nothing is
	 * held; the rest is the tool's). Asked before the press is read in the
	 * world, so an owner that reads it on a plane of its own can fix the plane
	 * for the whole gesture here. Null or absent: the rule.
	 */
	claim?(event: PointerEvent, screen: Vec2): Claim | null;
	/** A gesture is over, by a release, a cancel, a lost capture or a second finger. */
	gestureEnded?(): void;
	/** How much nearer a turn of the wheel goes, as a power of e per unit; absent for the usual rate. */
	wheelRate?(event: WheelEvent): number;
}

/** Screen pixels of movement before a click becomes a drag. */
const DRAG_THRESHOLD = 3;

/** How much nearer one unit of the wheel's travel goes, as a power of e. */
const WHEEL_RATE = 0.0015;

/** Whether a press pans whatever the tool is doing: the middle button, or Alt with the primary one. */
const pansWhatever = (event: PointerEvent) => event.button === 1 || (event.button === 0 && event.altKey);

export class Pointers {
	/** Whether the last press or move was a finger, so tolerances can grow to fit one. */
	touching = false;

	/**
	 * Last known pointer position in world units, or null before the pointer has
	 * ever been over the element. Paste-at-cursor needs this, and there is no DOM
	 * element to ask.
	 */
	world: Vec2 | null = null;

	private owner: PointerOwner;
	private element: HTMLElement;

	/** Presses counted at roughly the same spot, so a tool can see a double-click. */
	private clickCount = 1;
	private lastPress: { time: number; x: number; y: number; count: number } | null = null;

	private gesture: {
		pointerId: number;
		origin: Vec2;
		/** Where the press was on screen: a drag is a move past a few pixels from it, however slow. */
		pressScreen: Vec2;
		last: Vec2;
		lastScreen: Vec2;
		dragging: boolean;
		panning: boolean;
		/** The view is being turned: the gesture is the camera's and not the tool's. */
		orbiting: boolean;
		/** What a held press does once it moves. */
		then: 'pan' | 'orbit';
		/**
		 * A finger on empty space, not yet handed to the tool.
		 *
		 * With a mouse, pressing on nothing starts a marquee; with a finger it is
		 * far more often the start of a pan, and there is no middle button to say
		 * so. So the press is held back until it either moves — a pan — or lifts
		 * where it landed, at which point the tool gets the tap it was owed.
		 */
		deferred: PointerEvent | null;
	} | null = null;

	/** Fingers on the element, by pointer id, in CSS pixels. */
	private touches = new Map<number, Vec2>();
	/** Two fingers down: the gesture is a pinch, whatever the tool wanted. */
	private pinch: { a: number; b: number } | null = null;

	constructor(owner: PointerOwner) {
		this.owner = owner;
		this.element = owner.element;
		const element = this.element;
		element.addEventListener('pointerdown', this.onPointerDown);
		element.addEventListener('pointermove', this.onPointerMove);
		element.addEventListener('pointerup', this.onPointerUp);
		element.addEventListener('pointercancel', this.onPointerUp);
		element.addEventListener('pointerleave', this.onPointerLeave);
		element.addEventListener('lostpointercapture', this.onLostCapture);
		element.addEventListener('wheel', this.onWheel, { passive: false });
		element.addEventListener('contextmenu', this.onContextMenu);
	}

	dispose(): void {
		const element = this.element;
		element.removeEventListener('pointerdown', this.onPointerDown);
		element.removeEventListener('pointermove', this.onPointerMove);
		element.removeEventListener('pointerup', this.onPointerUp);
		element.removeEventListener('pointercancel', this.onPointerUp);
		element.removeEventListener('pointerleave', this.onPointerLeave);
		element.removeEventListener('lostpointercapture', this.onLostCapture);
		element.removeEventListener('wheel', this.onWheel);
		element.removeEventListener('contextmenu', this.onContextMenu);
	}

	/**
	 * Whether a tool has a gesture in flight, and the press is the tool's: a
	 * view that moves under it would move what it is holding.
	 */
	get holding(): boolean {
		const gesture = this.gesture;
		return gesture !== null && !gesture.panning && !gesture.orbiting && !gesture.deferred;
	}

	/** The gesture is over. */
	private end(): void {
		this.gesture = null;
		this.owner.gestureEnded?.();
	}

	private localPoint(event: PointerEvent | WheelEvent): Vec2 {
		const rect = this.element.getBoundingClientRect();
		return { x: event.clientX - rect.left, y: event.clientY - rect.top };
	}

	/**
	 * Pointer capture keeps a drag alive past the edge of the element. It throws
	 * if the pointer has already gone, and an exception here would abandon the
	 * rest of the handler mid-gesture.
	 */
	private capture(pointerId: number, on: boolean): void {
		try {
			if (on) this.element.setPointerCapture(pointerId);
			else this.element.releasePointerCapture(pointerId);
		} catch {
			// The gesture still works; it just stops tracking outside the element.
		}
	}

	private toPointer(event: PointerEvent, screen: Vec2): EditorPointer {
		const world = this.owner.toWorld(screen);
		const gesture = this.gesture;
		return {
			world,
			screen,
			origin: gesture?.origin ?? world,
			delta: gesture ? { x: world.x - gesture.last.x, y: world.y - gesture.last.y } : { x: 0, y: 0 },
			button: event.button,
			buttons: event.buttons,
			shift: event.shiftKey,
			ctrl: event.ctrlKey,
			alt: event.altKey,
			meta: event.metaKey,
			pointerId: event.pointerId,
			detail: this.clickCount,
			dragging: gesture?.dragging ?? false,
			native: event
		};
	}

	/** What a press belongs to. */
	private claim(event: PointerEvent, world: Vec2): Claim {
		// Middle button or Alt always pans, whatever the tool is doing.
		if (pansWhatever(event)) return 'pan';
		return this.touching && this.owner.nothingUnder(world) ? 'hold' : 'tool';
	}

	private onPointerDown = (event: PointerEvent) => {
		// A field left mid-edit is finished before the press does anything. The
		// browser would blur it too, but only after this handler has changed the
		// selection, and by then the panel it was in shows another part — or none
		// — and what was typed into it never reaches the part it was typed for.
		const focused = document.activeElement;
		if (focused instanceof HTMLElement && focused !== document.body) focused.blur();

		const screen = this.localPoint(event);
		this.touching = event.pointerType === 'touch';

		if (this.touching) {
			this.touches.set(event.pointerId, screen);
			this.capture(event.pointerId, true);
			if (this.touches.size === 2) {
				// A second finger makes it a pinch. Whatever the first one had begun
				// is called off rather than finished, since no release is coming for
				// it that means anything.
				if (this.gesture && !this.gesture.panning && !this.gesture.deferred) {
					this.owner.tool()?.cancel?.(this.owner.context());
				}
				if (this.gesture) this.end();
				const [a, b] = [...this.touches.keys()];
				this.pinch = { a, b };
				event.preventDefault();
				return;
			}
			if (this.touches.size > 2 || this.pinch) return;
		}

		// A double-click, counted from the presses rather than read off the event:
		// a `pointerdown` reports a click count of zero, and only the mouse events
		// that shadow it carry one. Same window and slop a browser uses, so it
		// agrees with what the rest of the page would call a double-click.
		const previous = this.lastPress;
		const quick = previous && event.timeStamp - previous.time < 400;
		const still =
			previous && Math.abs(screen.x - previous.x) < 6 && Math.abs(screen.y - previous.y) < 6;
		this.clickCount = quick && still ? previous.count + 1 : 1;
		this.lastPress = { time: event.timeStamp, x: screen.x, y: screen.y, count: this.clickCount };

		// An owner that reads the world on a plane of its own fixes it here, so the press is read on it.
		const claim = this.owner.claim?.(event, screen) ?? this.claim(event, this.owner.toWorld(screen));
		const world = this.owner.toWorld(screen);
		const panning = claim === 'pan';
		const orbiting = claim === 'orbit';
		const deferred = claim === 'hold' || claim === 'hold-orbit';
		this.gesture = {
			pointerId: event.pointerId,
			origin: world,
			pressScreen: screen,
			last: world,
			lastScreen: screen,
			dragging: false,
			panning,
			orbiting,
			then: claim === 'hold-orbit' ? 'orbit' : 'pan',
			deferred: deferred ? event : null
		};
		this.capture(event.pointerId, true);

		if (panning || orbiting) {
			this.owner.setCursor('grabbing');
			event.preventDefault();
			return;
		}
		if (deferred) return;
		this.owner.tool()?.pointerDown?.(this.toPointer(event, screen), this.owner.context());
	};

	private onPointerMove = (event: PointerEvent) => {
		const screen = this.localPoint(event);
		this.world = this.owner.toWorld(screen);
		this.touching = event.pointerType === 'touch';
		const gesture = this.gesture;

		if (this.pinch) {
			const previous = this.touches.get(event.pointerId);
			const { a, b } = this.pinch;
			if (previous && (event.pointerId === a || event.pointerId === b)) {
				this.touches.set(event.pointerId, screen);
				const other = this.touches.get(event.pointerId === a ? b : a);
				if (other) {
					const [before, after]: [Pair, Pair] =
						event.pointerId === a ? [[previous, other], [screen, other]] : [[other, previous], [other, screen]];
					this.owner.navigator.pinch(before, after);
					this.owner.viewChanged();
					// What is under the pointer now that the view has moved.
					this.world = this.owner.toWorld(screen);
				}
			}
			return;
		}
		if (this.touching) this.touches.set(event.pointerId, screen);

		if (gesture?.deferred) {
			const moved = Math.hypot(screen.x - gesture.pressScreen.x, screen.y - gesture.pressScreen.y);
			if (moved <= DRAG_THRESHOLD) return;
			// It went somewhere: a finger dragging empty space is moving the page.
			gesture.deferred = null;
			if (gesture.then === 'orbit') {
				gesture.orbiting = true;
				this.owner.setCursor('grabbing');
			} else gesture.panning = true;
		}

		if (gesture?.orbiting) {
			this.owner.navigator.orbitBy?.(screen.x - gesture.lastScreen.x, screen.y - gesture.lastScreen.y);
			gesture.lastScreen = screen;
			gesture.last = this.owner.toWorld(screen);
			this.world = gesture.last;
			this.owner.viewChanged();
			return;
		}

		if (gesture?.panning) {
			this.owner.navigator.panBy(screen.x - gesture.lastScreen.x, screen.y - gesture.lastScreen.y, screen);
			gesture.lastScreen = screen;
			gesture.last = this.owner.toWorld(screen);
			// Read again: the pan has moved what is under the pointer.
			this.world = gesture.last;
			this.owner.viewChanged();
			return;
		}

		if (gesture && !gesture.dragging) {
			const moved = Math.hypot(screen.x - gesture.pressScreen.x, screen.y - gesture.pressScreen.y);
			if (moved > DRAG_THRESHOLD) gesture.dragging = true;
		}

		const pointer = this.toPointer(event, screen);
		if (gesture) {
			gesture.last = pointer.world;
			gesture.lastScreen = screen;
		}
		this.owner.tool()?.pointerMove?.(pointer, this.owner.context());
	};

	private onPointerUp = (event: PointerEvent) => {
		const screen = this.localPoint(event);
		const gesture = this.gesture;
		this.capture(event.pointerId, false);
		this.touches.delete(event.pointerId);

		if (this.pinch) {
			// The pinch ends when either finger lifts. The one still down is not
			// handed to the tool as a fresh press: it did not land where it is now.
			if (this.touches.size < 2) {
				this.pinch = null;
				this.owner.navigator.pinchEnd?.();
			}
			return;
		}
		// A finger left over from a pinch, or a third one, has no gesture.
		if (!gesture) return;

		if (gesture.deferred) {
			// Lifted where it landed: a tap, which the tool now gets as the press
			// and release it would have seen from a mouse.
			const down = gesture.deferred;
			gesture.deferred = null;
			// A cancelled finger did not lift where it landed: no tap is owed.
			if (event.type === 'pointercancel') {
				this.end();
				return;
			}
			this.owner.tool()?.pointerDown?.(this.toPointer(down, gesture.lastScreen), this.owner.context());
		}
		const pointer = this.toPointer(event, screen);
		this.end();

		if (gesture.panning || gesture.orbiting) {
			this.owner.setCursor(this.owner.tool()?.cursor ?? null);
			return;
		}
		this.owner.tool()?.pointerUp?.(pointer, this.owner.context());
	};

	/**
	 * The browser took the pointer away from the element: the rest of the
	 * gesture will not be heard, so it is called off rather than left going.
	 * Our own release, after the pointer is up, finds no gesture and does nothing.
	 */
	private onLostCapture = (event: PointerEvent) => {
		const gesture = this.gesture;
		if (!gesture || event.pointerId !== gesture.pointerId) return;
		this.end();
		if (gesture.panning || gesture.orbiting) this.owner.setCursor(this.owner.tool()?.cursor ?? null);
		else if (!gesture.deferred) this.owner.tool()?.cancel?.(this.owner.context());
	};

	private onPointerLeave = () => {
		if (this.gesture) return;
		this.owner.tool()?.pointerLeave?.(this.owner.context());
	};

	private onWheel = (event: WheelEvent) => {
		event.preventDefault();
		const screen = this.localPoint(event);
		const wheel: EditorWheel = {
			world: this.owner.toWorld(screen),
			screen,
			deltaY: event.deltaY,
			shift: event.shiftKey,
			ctrl: event.ctrlKey
		};
		if (this.owner.tool()?.wheel?.(wheel, this.owner.context()) === true) return;

		if (event.shiftKey && !event.ctrlKey) {
			this.owner.navigator.panBy(-event.deltaY, 0);
		} else {
			// A circuit editor is not a document: the wheel zooms, as it does in
			// every schematic tool people already know.
			this.owner.navigator.zoomAt(screen, Math.exp(-event.deltaY * (this.owner.wheelRate?.(event) ?? WHEEL_RATE)));
		}
		this.owner.viewChanged();
	};

	private onContextMenu = (event: MouseEvent) => {
		event.preventDefault();
	};
}
