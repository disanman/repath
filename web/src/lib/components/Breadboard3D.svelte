<script lang="ts">
	/**
	 * Host for the breadboard in 3D: the same board, the same table, looked at
	 * with a free camera. Reached only through a dynamic import, with three.js
	 * behind it.
	 *
	 * Wiring only, as in `Breadboard.svelte`. What is drawn is `boardScene`, how
	 * it is looked at is `OrbitRig`, and both are checked without a browser.
	 *
	 * A preview for now: it is looked at, not built in. The camera is moved by
	 * the mouse and the wheel.
	 */
	import { untrack } from 'svelte';
	import type { Vec2 } from '$lib/canvas';
	import { layTable } from '$lib/breadboard/table';
	import { OrbitRig, mixPose, planeHit, unitAt, type Pose, type Preset } from '$lib/breadboard/three/camera';
	import { boardScene, sceneTriangles } from '$lib/breadboard/three/scene';
	import { Stage } from '$lib/breadboard/three/stage';
	import { DRAWER_QUERY } from '$lib/drawers';
	import { readTheme } from '$lib/schematic/draw';
	import { typingTarget } from '$lib/shortcuts';
	import { app } from '$lib/state.svelte';

	/** Called when the context is lost and does not come back: the page shows the flat board. */
	let { onLost }: { onLost: () => void } = $props();

	/** How long a lost context is waited for. */
	const RESTORE_WAIT = 3000;
	/** How long a change of preset takes. */
	const PRESET_TIME = 200;
	/** Pixels a press moves before it is a drag: as the flat editor counts it. */
	const DRAG_START = 3;
	/** Radians of orbit for a pixel of drag. */
	const ORBIT_RATE = 0.008;
	/** How much nearer one unit of wheel goes, as a power of e; a pinch on a trackpad arrives finer. */
	const WHEEL_RATE = 0.0015;
	const PINCH_RATE = 0.01;

	let host = $state<HTMLDivElement | null>(null);
	let canvas = $state<HTMLCanvasElement | null>(null);
	let stage = $state.raw<Stage | null>(null);
	const rig = new OrbitRig();
	/** Whether the camera has been put somewhere yet: not before the view has a size. */
	let posed = false;
	let moving = 0;

	const table = $derived(app.breadboard ? layTable(app.schematic, app.breadboard) : null);
	const scene = $derived(
		app.breadboard && table ? boardScene({ schematic: app.schematic, breadboard: app.breadboard, table }) : null
	);

	function reducedMotion(): boolean {
		return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	}

	function show() {
		stage?.setCamera(rig.frame, rig.pose.distance);
	}

	/** Stop a preset on its way: a hand on the camera has it. */
	function settle() {
		cancelAnimationFrame(moving);
		moving = 0;
	}

	function moveTo(pose: Pose) {
		settle();
		if (reducedMotion()) {
			rig.pose = pose;
			show();
			return;
		}
		const from = rig.pose;
		const began = performance.now();
		const step = (now: number) => {
			const t = Math.min((now - began) / PRESET_TIME, 1);
			// Ease out: quick away, slow to rest.
			rig.pose = mixPose(from, pose, 1 - (1 - t) ** 3);
			show();
			moving = t < 1 ? requestAnimationFrame(step) : 0;
		};
		moving = requestAnimationFrame(step);
	}

	/** What a board opens on: from an angle, or from above where the window is narrow and a hole is small. */
	function opening(): Preset {
		return window.matchMedia(DRAWER_QUERY).matches ? 'top' : 'angle';
	}

	export function preset(name: Preset) {
		moveTo(rig.presetPose(name));
	}

	export function fitToContent() {
		preset('fit');
	}

	$effect(() => {
		if (!host || !canvas) return;
		let created: Stage;
		try {
			created = new Stage(canvas);
		} catch {
			// The probe had a context a moment ago and the renderer got none: the flat board, with its note.
			onLost();
			return;
		}
		const element = canvas;
		created.setBackground(readTheme(host).background);
		created.onFrame = (info) => {
			element.dataset.frames = String(info.frames);
			element.dataset.calls = String(info.calls);
			element.dataset.triangles = String(info.triangles);
			element.dataset.textures = String(info.textures);
		};
		stage = created;
		app.board3d = true;

		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			if (width <= 0 || height <= 0) return;
			rig.size = { width, height };
			created.resize(width, height, window.devicePixelRatio || 1);
			if (!posed) {
				posed = true;
				const bounds = untrack(() => scene)?.bounds;
				if (bounds) rig.bounds = bounds;
				rig.preset(opening());
			}
			show();
		});
		observer.observe(host);

		// A context can be taken away: a driver reset, too many tabs. One that
		// comes back draws the same scene again; one that does not is given up.
		let waiting: ReturnType<typeof setTimeout> | undefined;
		const lost = (event: Event) => {
			event.preventDefault();
			waiting = setTimeout(onLost, RESTORE_WAIT);
		};
		const restored = () => {
			clearTimeout(waiting);
			const now = untrack(() => scene);
			if (now) created.setScene(now);
			show();
		};
		element.addEventListener('webglcontextlost', lost);
		element.addEventListener('webglcontextrestored', restored);

		return () => {
			clearTimeout(waiting);
			settle();
			observer.disconnect();
			element.removeEventListener('webglcontextlost', lost);
			element.removeEventListener('webglcontextrestored', restored);
			created.dispose();
			stage = null;
			app.board3d = false;
		};
	});

	$effect(() => {
		const active = stage;
		const shown = scene;
		if (!active || !canvas || !shown) return;
		active.setScene(shown);
		if (shown.bounds) rig.bounds = shown.bounds;
		const count = (kind: string) => String(shown.items.filter((item) => item.kind === kind).length);
		canvas.dataset.boards = count('board');
		canvas.dataset.parts = count('part');
		canvas.dataset.jumpers = count('jumper');
		canvas.dataset.holes = String(shown.holes.reduce((sum, set) => sum + set.points.length, 0));
		canvas.dataset.budget = String(sceneTriangles(shown));
	});

	// A board arrives whole, so it is framed, as the flat board fits one.
	$effect(() => {
		void app.arrivals;
		queueMicrotask(() => {
			if (!posed) return;
			settle();
			rig.preset(opening());
			show();
		});
	});

	// The print is text: painted again once the font it is set in has arrived.
	$effect(() => {
		const active = stage;
		if (!active || !document.fonts) return;
		let alive = true;
		void document.fonts.load('12px "Geist Mono Variable"').then(() => {
			if (alive) active.repaint();
		});
		return () => (alive = false);
	});

	type Drag = { id: number; mode: 'pan' | 'orbit'; last: Vec2; started: boolean };
	let drag: Drag | null = null;

	function at(event: PointerEvent | WheelEvent): Vec2 {
		const box = canvas!.getBoundingClientRect();
		return { x: event.clientX - box.left, y: event.clientY - box.top };
	}

	function onPointerDown(event: PointerEvent) {
		if (drag || !canvas) return;
		// The right button, or Ctrl with the left as a trackpad makes one, turns
		// the camera. Everything else moves it over the table.
		const orbit = event.button === 2 || (event.button === 0 && event.ctrlKey);
		if (!orbit && event.button !== 0 && event.button !== 1) return;
		if (event.button === 1) event.preventDefault();
		settle();
		drag = { id: event.pointerId, mode: orbit ? 'orbit' : 'pan', last: at(event), started: false };
		canvas.setPointerCapture(event.pointerId);
	}

	function onPointerMove(event: PointerEvent) {
		if (!drag || event.pointerId !== drag.id) return;
		const now = at(event);
		if (!drag.started && Math.hypot(now.x - drag.last.x, now.y - drag.last.y) < DRAG_START) return;
		drag.started = true;
		if (drag.mode === 'orbit') {
			rig.orbit(-(now.x - drag.last.x) * ORBIT_RATE, -(now.y - drag.last.y) * ORBIT_RATE);
		} else {
			rig.pan(drag.last, now);
		}
		drag.last = now;
		show();
	}

	function onPointerUp(event: PointerEvent) {
		if (drag && event.pointerId === drag.id) drag = null;
	}

	// Not passive: the page must not scroll or zoom under the wheel.
	$effect(() => {
		const element = canvas;
		if (!element) return;
		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			settle();
			if (event.shiftKey && !event.ctrlKey) {
				// Sideways, by what the wheel's travel covers on the table at this distance.
				const travel = (event.deltaX || event.deltaY) * unitAt(rig.size, rig.pose.distance);
				const [x, , z] = rig.frame.right;
				rig.panBy(x * travel, z * travel);
			} else {
				const anchor = at(event);
				const rate = event.ctrlKey ? PINCH_RATE : WHEEL_RATE;
				rig.dolly(Math.exp(event.deltaY * rate), planeHit(rig.ray(anchor)) ? anchor : undefined);
			}
			show();
		};
		element.addEventListener('wheel', onWheel, { passive: false });
		return () => element.removeEventListener('wheel', onWheel);
	});

	const PRESET_KEYS: Readonly<Record<string, Preset>> = { '0': 'fit', '1': 'top', '2': 'angle', '3': 'low' };

	function onKeyDown(event: KeyboardEvent) {
		const target = event.target as HTMLElement | null;
		if (typingTarget(target)) return;
		if (event.ctrlKey || event.metaKey) {
			const key = event.key.toLowerCase();
			if (key === 'z' || key === 'y') {
				event.preventDefault();
				if (key === 'y' || event.shiftKey) app.redo();
				else app.undo();
			}
			return;
		}
		if (event.altKey) return;
		if (Object.hasOwn(PRESET_KEYS, event.key)) {
			preset(PRESET_KEYS[event.key]);
			return;
		}
		switch (event.key) {
			case ' ':
				if (target?.closest('button, a[href], [role="button"]')) return;
				event.preventDefault();
				app.togglePlay();
				break;
			case 'f':
			case 'F':
				fitToContent();
				break;
			case 'Escape':
				app.selection = [];
				break;
		}
	}
</script>

<svelte:window onkeydown={onKeyDown} />

<div class="host" bind:this={host} role="application" aria-label="Breadboard" data-render="3d">
	<canvas
		bind:this={canvas}
		data-layer="three"
		onpointerdown={onPointerDown}
		onpointermove={onPointerMove}
		onpointerup={onPointerUp}
		onpointercancel={onPointerUp}
		oncontextmenu={(event) => {
			// The right button is the camera's. Linux and macOS ask for the menu at
			// the press, before any drag can say so, so it is never opened here.
			event.preventDefault();
		}}
	></canvas>
</div>

<style>
	.host {
		position: relative;
		width: 100%;
		height: 100%;
		min-height: 0;
		background: var(--canvas-bg);
		overflow: hidden;
		touch-action: none;
		user-select: none;
	}

	canvas {
		display: block;
		width: 100%;
		height: 100%;
		cursor: grab;
	}
</style>
