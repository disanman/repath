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
	 * the mouse and the wheel. A hole under the pointer lights its net and says
	 * what it is, and a click picks a part or a jumper for the inspector. A run
	 * is shown on it, and its push buttons and pots are worked with the pointer.
	 */
	import { t } from '$lib/i18n';
	import { untrack } from 'svelte';
	import type { Vec2 } from '$lib/canvas';
	import { stripOf } from '$lib/breadboard/board';
	import { partBody } from '$lib/breadboard/draw';
	import { socketPrint } from '$lib/breadboard/footprints';
	import type { Hovered } from '$lib/breadboard/hover';
	import { BoardRun } from '$lib/breadboard/liveboard.svelte';
	import { drawnRatio, webglProbe } from '$lib/breadboard/probe';
	import { layTable } from '$lib/breadboard/table';
	import { OrbitRig, mixPose, planeHit, unitAt, type Pose, type Preset } from '$lib/breadboard/three/camera';
	import { liveLook, liveTriangles } from '$lib/breadboard/three/live';
	import { createLookTool } from '$lib/breadboard/three/look';
	import { bodyFrame, markScene, netFrames, netHoles } from '$lib/breadboard/three/marks';
	import { pickRay, reachAt } from '$lib/breadboard/three/pick';
	import { pieceTriangles, type Piece } from '$lib/breadboard/three/pieces';
	import { boardScene, sceneTriangles } from '$lib/breadboard/three/scene';
	import { surfaceHeight } from '$lib/breadboard/three/space';
	import { Stage } from '$lib/breadboard/three/stage';
	import { DRAWER_QUERY } from '$lib/drawers';
	import { readTheme, type Theme } from '$lib/schematic/draw';
	import { netLabel } from '$lib/schematic/nets';
	import { typingTarget } from '$lib/shortcuts';
	import { app } from '$lib/state.svelte';
	import { formatWithUnit } from '$lib/units';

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

	const compiled = $derived(app.compiledBreadboard);
	let theme = $state.raw<Theme | null>(null);
	const selection = $derived(new Set(app.selection));
	/** The scene as it is drawn: what is selected is tinted, and a selected jumper is thicker. */
	const drawn = $derived(scene && theme ? markScene(scene, selection, theme.accent) : scene);

	/** What is drawn over the board: a frame round each strip of the hovered net, and round each selected part. */
	const marks = $derived.by((): { pieces: Piece[]; holes: Map<string, string> } => {
		const pieces: Piece[] = [];
		let holes = new Map<string, string>();
		if (!app.breadboard || !table || !theme) return { pieces, holes };
		const net = app.hoverNet;
		if (net !== null && compiled) {
			pieces.push(...netFrames(app.breadboard, table, compiled.holeNet, net, theme.accent));
			holes = netHoles(compiled.holeNet, net, theme.accent);
		}
		for (const id of selection) {
			const instance = app.schematic.instances.find((i) => i.id === id);
			const placement = app.breadboard.placements.find((p) => p.part === id);
			const body = instance && partBody(table, placement, instance);
			if (!body) continue;
			const { x, y, w, h } = body.bounds;
			const on = surfaceHeight(app.breadboard, { x: x + w / 2, y: y + h / 2 });
			pieces.push(...bodyFrame(body.bounds, on, theme.accent));
		}
		return { pieces, holes };
	});

	/** The hole under the pointer, and what the readout beside it says: as on the flat board. */
	let hovered = $state<Hovered | null>(null);
	/** The hovered net's voltage at the instant shown, while there is a run. */
	let hoverVolts = $state<string | null>(null);
	/** The run at the playhead, read once a frame: the flat board reads the same. */
	const run = new BoardRun();
	/** Triangles the run adds to a frame: its glows, and a burnt LED's crack. */
	let liveExtra = $state(0);
	/** Counts the contexts that came back, so a paused run is drawn on the scene made again. */
	let restores = $state(0);
	const readout = $derived.by(() => {
		if (!hovered || !compiled) return null;
		const holder = app.schematic.instances.find((i) => i.id === hovered!.on);
		const name = holder ? `${holder.name} ${socketPrint(holder, hovered.hole)}` : hovered.hole;
		const strip = holder ? null : stripOf(hovered.hole);
		const net = hovered.net === null ? null : compiled.compiled.connectivity.nets[hovered.net];
		const label = net && net.pins.length > 0 ? netLabel(net, '') : t('Nothing connected');
		return { title: strip ? `${name} · ${strip}` : name, net: label, x: hovered.screen.x, y: hovered.screen.y };
	});

	const look = createLookTool({
		pick: (screen) => {
			if (!app.breadboard || !table || !scene) return null;
			const input = { schematic: app.schematic, breadboard: app.breadboard, table, scene };
			return pickRay(rig.ray(screen), input, reachAt(rig.size));
		},
		board: () => (app.breadboard && compiled ? { breadboard: app.breadboard, holeNet: compiled.holeNet } : null),
		hover: (next) => {
			hovered = next;
			const net = next?.net ?? null;
			if (net !== app.hoverNet) app.hoverNet = net;
		},
		select: (ids) => {
			if (ids.length !== app.selection.length || ids.some((id, i) => id !== app.selection[i])) app.selection = ids;
		},
		operating: () => app.locked,
		part: (id) => app.schematic.instances.find((i) => i.id === id),
		press: (id) => app.pressButton(id),
		release: () => app.releaseButton(),
		turn: (id, key, value, first) => app.turn(id, key, value, first)
	});

	// Another circuit, by undo or anything else, has other nets: the hovered one is of the old.
	$effect(() => {
		void compiled;
		untrack(() => look.leave());
	});
	$effect(() => () => {
		look.up();
		if (app.hoverNet !== null) app.hoverNet = null;
	});

	function reducedMotion(): boolean {
		return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	}

	/** Where the pointer is over the view with no button held; null when it is not. */
	let pointer: Vec2 | null = null;

	function show() {
		stage?.setCamera(rig.frame, rig.pose.distance);
		// The board moved under the pointer: what is under it now is asked again.
		if (pointer && !drag) look.move(pointer);
		// Where the camera is, for a check that has to find a hole on the screen.
		if (canvas) {
			const { target, distance, turn, tilt } = rig.pose;
			canvas.dataset.pose = [target.x, target.y, distance, turn, tilt].map((n) => n.toFixed(4)).join(' ');
		}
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
		// Read into a constant: this effect must not come to depend on what it sets.
		const colours = readTheme(host);
		theme = colours;
		created.setBackground(colours.background);
		created.onFrame = (info) => {
			element.dataset.frames = String(info.frames);
			element.dataset.calls = String(info.calls);
			element.dataset.triangles = String(info.triangles);
			element.dataset.textures = String(info.textures);
			// For a check that a lens is lit: the colour at a point it names, read while the frame is still there.
			const probe = element.dataset.probe?.split(' ').map(Number);
			if (probe?.length === 2) element.dataset.pixel = created.pixel(probe[0], probe[1]).join(' ');
		};
		stage = created;
		app.board3d = true;

		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			if (width <= 0 || height <= 0) return;
			rig.size = { width, height };
			created.resize(width, height, drawnRatio(webglProbe(), window.devicePixelRatio || 1));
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
			const now = untrack(() => drawn);
			if (now) created.setScene(now);
			// The new scene has no run on it: the run effect puts it back.
			restores += 1;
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
		const shown = drawn;
		if (!active || !canvas || !shown) return;
		active.setScene(shown);
		if (shown.bounds) rig.bounds = shown.bounds;
		const count = (kind: string) => String(shown.items.filter((item) => item.kind === kind).length);
		canvas.dataset.boards = count('board');
		canvas.dataset.parts = count('part');
		canvas.dataset.jumpers = count('jumper');
		canvas.dataset.holes = String(shown.holes.reduce((sum, set) => sum + set.points.length, 0));
	});

	$effect(() => {
		const active = stage;
		const shown = drawn;
		if (!active || !canvas || !shown) return;
		active.setMarks(marks.pieces, marks.holes);
		const marked = marks.pieces.reduce((sum, piece) => sum + pieceTriangles(piece), 0);
		canvas.dataset.budget = String(sceneTriangles(shown) + marked + liveExtra);
		canvas.dataset.marks = String(marks.pieces.length);
	});

	// The run, on what is drawn. After the effect that draws the board, so a
	// board made again has its run on it in the same frame.
	$effect(() => {
		const active = stage;
		const shown = drawn;
		const element = canvas;
		void restores;
		if (!active || !element || !shown) return;
		const none = () => {
			active.setLive(null);
			delete element.dataset.lit;
			if (liveExtra !== 0) liveExtra = 0;
			if (hoverVolts !== null) hoverVolts = null;
		};
		if (!app.live) {
			untrack(none);
			return;
		}
		let frame = 0;
		// What was last shown: a frame is drawn for a new instant, not for every tick of a paused run.
		let last = '';
		run.reset();
		const step = () => {
			const live = run.sample();
			const board = app.compiledBreadboard;
			if (live && board && app.breadboard) {
				const source = { schematic: app.schematic, breadboard: app.breadboard, scene: shown, holeNet: board.holeNet };
				const now = liveLook(source, live);
				// What is shown, not the instant: a stopped run seeks to a time, and the next sample of it settles to other values.
				const key = [live.time, [...now.lit], [...now.holes.values()].join(',')].join('|') + [...live.pressed];
				if (key !== last) {
					last = key;
					active.setLive(now);
					element.dataset.lit = [...now.lit].map(([name, lit]) => `${name}=${lit.toFixed(2)}`).join(' ');
					const extra = liveTriangles(now);
					if (extra !== liveExtra) liveExtra = extra;
				}
				const net = hovered?.net ?? null;
				const volts = net === null ? undefined : live.netVoltage.get(net);
				const text = volts === undefined || live.floating.has(net!) ? null : formatWithUnit(volts, 'V');
				if (text !== hoverVolts) hoverVolts = text;
			} else if (last !== '') {
				last = '';
				none();
			}
			frame = requestAnimationFrame(step);
		};
		untrack(step);
		return () => cancelAnimationFrame(frame);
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

	type Drag = { id: number; mode: 'pan' | 'orbit'; button: number; last: Vec2; started: boolean };
	let drag: Drag | null = null;
	/** The pointer that holds a control of a running circuit: a push button, a pot. */
	let holding: number | null = null;

	function at(event: PointerEvent | WheelEvent): Vec2 {
		const box = canvas!.getBoundingClientRect();
		return { x: event.clientX - box.left, y: event.clientY - box.top };
	}

	function onPointerDown(event: PointerEvent) {
		if (drag || holding !== null || !canvas) return;
		// During a run a press on a push button or a pot works it, and the camera stays.
		if (event.button === 0 && !event.ctrlKey && look.down(at(event))) {
			settle();
			holding = event.pointerId;
			canvas.setPointerCapture(event.pointerId);
			return;
		}
		// The right button, or Ctrl with the left as a trackpad makes one, turns
		// the camera. Everything else moves it over the table.
		const orbit = event.button === 2 || (event.button === 0 && event.ctrlKey);
		if (!orbit && event.button !== 0 && event.button !== 1) return;
		if (event.button === 1) event.preventDefault();
		settle();
		drag = { id: event.pointerId, mode: orbit ? 'orbit' : 'pan', button: event.button, last: at(event), started: false };
		canvas.setPointerCapture(event.pointerId);
	}

	function onPointerMove(event: PointerEvent) {
		if (holding !== null) {
			if (event.pointerId === holding) look.drag(at(event), event.shiftKey);
			return;
		}
		if (!drag) {
			// A finger has nothing under it until it presses.
			if (event.pointerType !== 'touch') look.move((pointer = at(event)));
			return;
		}
		if (event.pointerId !== drag.id) return;
		const now = at(event);
		if (!drag.started && Math.hypot(now.x - drag.last.x, now.y - drag.last.y) < DRAG_START) return;
		if (!drag.started) {
			pointer = null;
			look.leave();
		}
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
		if (holding !== null) {
			if (event.pointerId !== holding) return;
			holding = null;
			look.up();
			return;
		}
		if (!drag || event.pointerId !== drag.id) return;
		// A press that did not move is a click: it picks what is under it.
		const click = !drag.started && drag.mode === 'pan' && drag.button === 0 && event.type === 'pointerup';
		drag = null;
		if (click) look.click(at(event));
	}

	// Not passive: the page must not scroll or zoom under the wheel.
	$effect(() => {
		const element = canvas;
		if (!element) return;
		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			// A pot of a running circuit under the pointer turns, a notch a step.
			if (!event.ctrlKey && look.wheel(at(event), event.deltaY, event.shiftKey)) {
				settle();
				return;
			}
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
			pointer = at(event);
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

<div class="host" bind:this={host} role="application" aria-label={t('Breadboard')} data-render="3d">
	<canvas
		bind:this={canvas}
		data-layer="three"
		onpointerdown={onPointerDown}
		onpointermove={onPointerMove}
		onpointerup={onPointerUp}
		onpointercancel={onPointerUp}
		onpointerleave={() => {
			pointer = null;
			look.leave();
		}}
		oncontextmenu={(event) => {
			// The right button is the camera's. Linux and macOS ask for the menu at
			// the press, before any drag can say so, so it is never opened here.
			event.preventDefault();
		}}
	></canvas>
	{#if readout}
		<div class="readout" data-testid="hole-readout" style="left: {readout.x + 14}px; top: {readout.y + 14}px">
			<strong>{readout.title}</strong>
			<span>{readout.net}</span>
			{#if hoverVolts}<span class="volts">{hoverVolts}</span>{/if}
		</div>
	{/if}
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

	.readout {
		position: absolute;
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		padding: 0.25rem 0.45rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-xs);
		background: var(--raised);
		color: var(--label-dim);
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		white-space: nowrap;
		pointer-events: none;
	}

	.readout strong {
		color: var(--text);
		font-weight: 600;
	}

	.readout .volts {
		color: var(--text);
	}
</style>
