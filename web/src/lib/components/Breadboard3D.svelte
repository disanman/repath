<script lang="ts">
	/**
	 * Host for the breadboard in 3D: the same board, the same table, looked at
	 * with a free camera. Reached only through a dynamic import, with three.js
	 * behind it.
	 *
	 * Wiring only, as in `Breadboard.svelte`. What is drawn is `boardScene`, how
	 * it is looked at is `OrbitRig`, and both are checked without a browser.
	 *
	 * It is built in as the flat board is: the board's own tools, given what the
	 * camera sees under the pointer (`Editor3D`). What a tool holds is drawn
	 * lifted over the board, where its legs would land. The camera is moved by
	 * the middle button, the right one, Ctrl, the wheel, or a press on the bare
	 * table. A hole under the pointer lights its net and says what it is. A run
	 * is shown on it, and its push buttons and pots are worked with the pointer.
	 */
	import { t } from '$lib/i18n';
	import { untrack } from 'svelte';
	import type { Vec2 } from '$lib/canvas';
	import { stripOf } from '$lib/breadboard/board';
	import { partBody } from '$lib/breadboard/draw';
	import { onBoard } from '$lib/breadboard/edit';
	import { socketPrint } from '$lib/breadboard/footprints';
	import type { Hovered } from '$lib/breadboard/hover';
	import { BoardRun } from '$lib/breadboard/liveboard.svelte';
	import { drawnRatio, webglProbe } from '$lib/breadboard/probe';
	import { layTable } from '$lib/breadboard/table';
	import { createBoardPlaceTool, createBoardTool, type BoardSource, type BoardTool } from '$lib/breadboard/tools';
	import { OrbitRig, mixPose, type Pose, type Preset } from '$lib/breadboard/three/camera';
	import { Editor3D } from '$lib/breadboard/three/editor';
	import { NO_GHOST, ghostOf } from '$lib/breadboard/three/ghost';
	import { insetBox } from '$lib/breadboard/three/inset';
	import { liveLook, liveTriangles } from '$lib/breadboard/three/live';
	import { bodyFrame, markScene, netFrames, netHoles } from '$lib/breadboard/three/marks';
	import { pieceTriangles, type Piece } from '$lib/breadboard/three/pieces';
	import { boardScene, sceneTriangles } from '$lib/breadboard/three/scene';
	import { surfaceHeight, toScene } from '$lib/breadboard/three/space';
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
	let editor = $state.raw<Editor3D | null>(null);
	/** Counts what the tool in hand says it previews: it is read again when it changes. */
	let previews = $state(0);
	/** What is held in the hand, drawn lifted. */
	const ghost = $derived.by(() => {
		void previews;
		const active = editor;
		if (!active || !app.breadboard || !table || !theme) return NO_GHOST;
		return ghostOf(
			active.current?.preview() ?? null,
			{ schematic: app.schematic, breadboard: app.breadboard, table },
			{ accent: theme.accent, danger: theme.danger },
			active.pointerAt
		);
	});
	/** The parts and jumpers the held ones replace, joined: the board is made again only when they change. */
	const hidden = $derived(ghost.hides.join('|'));
	/** The scene as it is drawn: what is selected is tinted, and a selected jumper is thicker. What is held in the hand is not there. */
	const drawn = $derived.by(() => {
		if (!scene || !theme) return scene;
		const marked = markScene(scene, selection, theme.accent);
		if (hidden === '') return marked;
		const away = new Set(hidden.split('|'));
		return { ...marked, items: marked.items.filter((item) => !away.has(item.id)) };
	});

	/** The magnified square above a finger that drags an end: where it is on the screen, null when there is none. */
	const inset = $derived(ghost.inset ? insetBox(ghost.inset.finger, rig.size) : null);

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
		pieces.push(...ghost.marks);
		for (const [key, colour] of ghost.holes) holes.set(key, colour);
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

	/** What the board last refused, said at its foot for a moment. */
	let note = $state<string | null>(null);
	let noteTimer: ReturnType<typeof setTimeout> | undefined;
	function say(text: string) {
		note = text;
		clearTimeout(noteTimer);
		noteTimer = setTimeout(() => (note = null), 3200);
	}
	$effect(() => () => clearTimeout(noteTimer));
	// What the app refuses on its own, a turn from the inspector or a key.
	$effect(() => {
		const said = app.boardNote;
		if (said) untrack(() => say(said.text));
	});

	/** Whether the run note is drawing the eye: for a moment after an edit was refused, as on the flat board. */
	let nudged = $state(false);
	let refusalsSeen = 0;
	$effect(() => {
		const count = app.refusals;
		if (count === refusalsSeen) return;
		refusalsSeen = count;
		nudged = true;
		const settle = setTimeout(() => (nudged = false), 900);
		return () => clearTimeout(settle);
	});

	const source: BoardSource = {
		table: () => table,
		say,
		// The editor asks what is under the pointer, with the camera's eye: what the tools may say of it is not the news.
		hover: () => {},
		pick: (at) => editor?.pickFor(at) ?? null
	};
	const boardTool = createBoardTool(source);
	// Built once per kind and kept, as on the flat board: a tool holds the turn it was given.
	const placeTools = new Map<string, BoardTool>();
	function placeTool(kind: string): BoardTool {
		let tool = placeTools.get(kind);
		if (!tool) placeTools.set(kind, (tool = createBoardPlaceTool(kind, source)));
		return tool;
	}

	$effect(() => {
		const element = canvas;
		if (!element) return;
		const created = new Editor3D({
			element,
			rig,
			input: () => (app.breadboard && table && scene ? { schematic: app.schematic, breadboard: app.breadboard, table, scene } : null),
			hover: (next) => {
				hovered = next;
				const net = next?.net ?? null;
				if (net !== app.hoverNet) app.hoverNet = net;
			},
			netOf: (key) => app.compiledBreadboard?.holeNet.get(key) ?? null,
			wiring: () => app.tool.mode === 'wire',
			placing: () => app.tool.mode === 'place',
			moved: () => show(),
			previewed: () => (previews += 1),
			setCursor: (cursor) => {
				element.style.cursor = cursor ?? '';
			}
		});
		editor = created;
		// A handle for the console and for checks run against the dev server, as the flat board has.
		if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__editor3d = { editor: created, rig, app };
		return () => {
			created.dispose();
			editor = null;
			if (app.hoverNet !== null) app.hoverNet = null;
		};
	});

	$effect(() => {
		const active = editor;
		const tool = app.tool;
		if (!active) return;
		// A part with no place on a board, still in the hand from the schematic, is put down.
		if (tool.mode === 'place' && !onBoard(tool.kind)) {
			untrack(() => (app.tool = { mode: 'select' }));
			return;
		}
		untrack(() => active.setTool(tool.mode === 'place' ? placeTool(tool.kind) : boardTool));
	});

	// Another circuit, by undo or anything else, has other nets: the hovered one is of the old.
	$effect(() => {
		void compiled;
		untrack(() => {
			hovered = null;
			if (app.hoverNet !== null) app.hoverNet = null;
		});
	});

	function reducedMotion(): boolean {
		return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	}

	/** Where the mouse is over the view with no button held; null when it is not. */
	let pointer: Vec2 | null = null;

	function show() {
		stage?.setCamera(rig.frame, rig.pose.distance);
		// The board moved under the pointer: what is under it now is asked again.
		if (pointer) editor?.hoverAt(pointer);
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
			if (now) created.setScene(now, true);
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
		active.setGhost(ghost.pieces);
		active.setInset(ghost.inset && inset ? { at: toScene(ghost.inset.at), box: inset } : null);
		const marked = [...marks.pieces, ...ghost.pieces].reduce((sum, piece) => sum + pieceTriangles(piece), 0);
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

	/** The pointer, for what the camera moves under it: read from the mouse with no button down. */
	function trackPointer(event: PointerEvent) {
		if (event.pointerType === 'touch' || event.buttons !== 0) {
			pointer = null;
			return;
		}
		const box = canvas!.getBoundingClientRect();
		pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
	}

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
		// The tool in hand has first refusal: it may be mid-gesture, or turning a part in the hand.
		if (editor?.keyDown(event)) {
			event.preventDefault();
			return;
		}
		if (event.altKey) return;
		// A view that moves under a part in the hand would move it.
		if (Object.hasOwn(PRESET_KEYS, event.key)) {
			if (!editor?.holding) preset(PRESET_KEYS[event.key]);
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
				if (!editor?.holding) fitToContent();
				break;
			case 'Delete':
			case 'Backspace':
				event.preventDefault();
				app.deleteSelection();
				break;
			case 'r':
			case 'R':
				app.rotateSelection();
				break;
			case 'w':
			case 'W':
				app.tool = app.tool.mode === 'wire' ? { mode: 'select' } : { mode: 'wire' };
				break;
			case 'Escape':
				if (app.tool.mode !== 'select') app.tool = { mode: 'select' };
				else app.selection = [];
				break;
		}
	}
</script>

<svelte:window onkeydown={onKeyDown} />

<div class="stage">
	<div class="host" bind:this={host} role="application" aria-label={t('Breadboard')} data-render="3d">
		<canvas
			bind:this={canvas}
			data-layer="three"
			onpointerdown={trackPointer}
			onpointermove={trackPointer}
			onpointerleave={() => (pointer = null)}
			oncontextmenu={(event) => {
				// The right button is the camera's. Linux and macOS ask for the menu at
				// the press, before any drag can say so, so it is never opened here.
				event.preventDefault();
			}}
		></canvas>
	</div>
	{#if inset}
		<div class="inset" data-testid="touch-inset" style="left: {inset.x}px; top: {inset.y}px; width: {inset.size}px; height: {inset.size}px"></div>
	{/if}
	{#if app.locked}
		<p class="note" role="status" data-nudged={nudged ? '' : undefined}>Running. Stop to edit.</p>
	{:else if note}
		<p class="note" role="status" data-testid="board-note">{note}</p>
	{/if}
	{#if readout}
		<div class="readout" data-testid="hole-readout" style="left: {readout.x + 14}px; top: {readout.y + 14}px">
			<strong>{readout.title}</strong>
			<span>{readout.net}</span>
			{#if hoverVolts}<span class="volts">{hoverVolts}</span>{/if}
		</div>
	{/if}
</div>

<style>
	.stage {
		position: relative;
		width: 100%;
		height: 100%;
		min-height: 0;
	}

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

	/* At the foot of the board, out of the way of the parts: the run, or what was refused. */
	.inset {
		position: absolute;
		box-sizing: border-box;
		border: 1.5px solid var(--accent);
		border-radius: 0.35rem;
		pointer-events: none;
	}

	.note {
		position: absolute;
		left: 50%;
		bottom: 0.75rem;
		transform: translateX(-50%);
		max-width: calc(100% - 1.5rem);
		margin: 0;
		padding: 0.2rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--raised);
		color: var(--text);
		font-size: var(--text-2xs);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		pointer-events: none;
		transition-property: color, border-color;
		transition-duration: var(--duration-base);
		transition-timing-function: var(--ease-out-strong);
	}

	.note[data-nudged] {
		border-color: var(--accent);
	}
</style>
