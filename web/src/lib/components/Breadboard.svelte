<script lang="ts">
	/**
	 * Host for the breadboard: a second client of the canvas editor, beside
	 * the schematic's. The board, its parts and jumpers drawn, the run shown
	 * on them, a hovered hole lighting its net, and the tools that build on it.
	 *
	 * Wiring only, as in `Schematic.svelte`. The drawing, the layout, the hit
	 * test and the tools live in `$lib/breadboard`, where they are tested
	 * without a browser.
	 */
	import { say as inLanguage, t } from '$lib/i18n';
	import { untrack } from 'svelte';
	import { CanvasEditor, type Painter, type Rect, type SceneItem, type SnapPoint, type Tool } from '$lib/canvas';
	import { drawBreadboard, drawLive, drawModules, drawTable, partBody, type BreadboardView, type LiveBoard } from '$lib/breadboard/draw';
	import { PITCH, stripOf } from '$lib/breadboard/board';
	import { jumperPath, onBoard, segmentDistance } from '$lib/breadboard/edit';
	import { socketPrint } from '$lib/breadboard/footprints';
	import type { Hovered } from '$lib/breadboard/hover';
	import { BoardRun } from '$lib/breadboard/liveboard.svelte';
	import { endPoint, layTable } from '$lib/breadboard/table';
	import { createBoardPlaceTool, createBoardTool, type BoardSource } from '$lib/breadboard/tools';
	import { drawnText } from '$lib/schematic/appearance';
	import { readTheme, setCurrentTheme, type Theme } from '$lib/schematic/draw';
	import type { Point } from '$lib/schematic/model';
	import { netLabel } from '$lib/schematic/nets';
	import { app } from '$lib/state.svelte';
	import { formatWithUnit } from '$lib/units';

	/** The table and the margin around it where a part or jumper is still picked. */
	const nearRegion = (r: Rect): Rect => {
		const margin = 40 * PITCH;
		return { x: r.x - margin, y: r.y - margin, w: r.w + 2 * margin, h: r.h + 2 * margin };
	};

	/** The part of a segment inside a rectangle, or null with none (Liang-Barsky). */
	function clipSegment(a: Point, b: Point, r: Rect): [Point, Point] | null {
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		let t0 = 0;
		let t1 = 1;
		const edges: Array<[number, number]> = [
			[-dx, a.x - r.x],
			[dx, r.x + r.w - a.x],
			[-dy, a.y - r.y],
			[dy, r.y + r.h - a.y]
		];
		for (const [p, q] of edges) {
			if (p === 0) {
				if (q < 0) return null;
				continue;
			}
			const t = q / p;
			if (p < 0) t0 = Math.max(t0, t);
			else t1 = Math.min(t1, t);
			if (t0 > t1) return null;
		}
		return [
			{ x: a.x + t0 * dx, y: a.y + t0 * dy },
			{ x: a.x + t1 * dx, y: a.y + t1 * dy }
		];
	}

	/** The longest piece of a jumper that is one item in the scene. */
	const JUMPER_PIECE = 10 * PITCH;
	/** Whether a box is near enough the table to index: a leg or jumper end in the air far off would cover the whole plane. */
	const nearTable = (r: Rect, around: Rect) => {
		const margin = 40 * PITCH;
		return (
			r.x >= around.x - margin &&
			r.y >= around.y - margin &&
			r.x + r.w <= around.x + around.w + margin &&
			r.y + r.h <= around.y + around.h + margin
		);
	};

	let host = $state<HTMLDivElement | null>(null);
	let editor = $state.raw<CanvasEditor | null>(null);
	let theme: Theme | null = null;

	const compiled = $derived(app.compiledBreadboard);
	const table = $derived(app.breadboard ? layTable(app.schematic, app.breadboard) : null);
	const faultNets = $derived(new Set(app.failure?.nets ?? []));
	const faultParts = $derived(new Set(app.failure?.parts ?? []));
	const selection = $derived(new Set(app.selection));

	function view(): BreadboardView | null {
		if (!app.breadboard || !table || !compiled || !theme) return null;
		return {
			schematic: app.schematic,
			breadboard: app.breadboard,
			table,
			theme,
			holeNet: compiled.holeNet,
			hoverNet: app.hoverNet,
			faultNets,
			faultParts,
			selection,
			mistakes: app.boardMistakes,
			hoverMistake: app.hoverMistake
		};
	}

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

	/** The hole under the pointer, and what the readout beside it says. */
	let hovered = $state<Hovered | null>(null);
	/** The hovered net's voltage at the instant shown, while there is a run. */
	let hoverVolts = $state<string | null>(null);

	const readout = $derived.by(() => {
		if (!hovered || !compiled) return null;
		const holder = app.schematic.instances.find((i) => i.id === hovered!.on);
		const name = holder ? `${holder.name} ${socketPrint(holder, hovered.hole)}` : hovered.hole;
		const strip = holder ? null : stripOf(hovered.hole);
		const net = hovered.net === null ? null : compiled.compiled.connectivity.nets[hovered.net];
		const label = net && net.pins.length > 0 ? netLabel(net, '') : t('Nothing connected');
		return { title: strip ? `${name} · ${strip}` : name, net: label, x: hovered.screen.x, y: hovered.screen.y };
	});

	const source: BoardSource = {
		table: () => table,
		view,
		say,
		hover: (next) => {
			hovered = next;
			const net = next?.net ?? null;
			if (net !== app.hoverNet) app.hoverNet = net;
		}
	};
	const boardTool = createBoardTool(source);
	// Built once per kind and kept, as on the schematic: a tool holds the turn it was given.
	const placeTools = new Map<string, Tool>();
	function placeTool(kind: string): Tool {
		let tool = placeTools.get(kind);
		if (!tool) placeTools.set(kind, (tool = createBoardPlaceTool(kind, source)));
		return tool;
	}

	/** The run at the playhead, as the live layer draws it; null with nothing live. */
	let live: LiveBoard | null = null;

	$effect(() => {
		if (!host) return;
		theme = readTheme(host);
		setCurrentTheme(theme);
		const created = new CanvasEditor(host, {
			layers: ['table', 'board', 'dynamic', 'overlay'],
			overlayLayer: 'overlay',
			gridSize: PITCH,
			hitTolerance: 7,
			// The hole that was under the pointer may not be once the view moves.
			onViewportChange: () => {
				if (!hovered) return;
				hovered = null;
				hoverVolts = null;
				app.hoverNet = null;
			},
			render: {
				table: (painter: Painter, e: CanvasEditor) => drawTable(painter, theme!, e.visibleBounds),
				board: (painter: Painter) => {
					const shown = view();
					if (shown) drawBreadboard(painter, shown);
				},
				dynamic: (painter: Painter) => {
					const shown = view();
					if (!shown) return;
					drawModules(painter, shown, live);
					if (live) drawLive(painter, shown, live);
				},
				overlay: () => {}
			}
		});
		created.viewport.limits = { minScale: 0.15, maxScale: 6 };
		editor = created;

		if (import.meta.env.DEV) {
			// A handle for the console and for checks run against the dev server.
			(window as unknown as Record<string, unknown>).__repath = {
				editor: created,
				app,
				get board() {
					return { table, live };
				}
			};
		}

		return () => {
			created.destroy();
			editor = null;
			// Only its own: switching between the board and the schematic mounts the
			// other view before this one is gone, and its handle is already there.
			const handle = window as unknown as Record<string, { editor?: unknown } | undefined>;
			if (import.meta.env.DEV && handle.__repath?.editor === created) delete handle.__repath;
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
		active.setTool(tool.mode === 'place' ? placeTool(tool.kind) : boardTool);
	});

	// What a fit takes in, and what a finger can land on.
	$effect(() => {
		const active = editor;
		const breadboard = app.breadboard;
		const laid = table;
		const jumping = app.tool.mode === 'wire';
		if (!active) return;
		// One item per area, so the empty table between two boards is not indexed,
		// and none can be picked, so a finger on the empty board pans it. A part or
		// a jumper can, so a finger on one takes hold of it at once rather than
		// waiting to see if it pans.
		const items: SceneItem[] = (laid?.areas ?? []).map((bounds, i) => ({
			id: `area${i}`,
			kind: 'area',
			bounds,
			z: 0,
			data: null,
			hit: () => false
		}));
		const points: SnapPoint[] = [];
		if (breadboard && laid?.bounds) {
			const placements = new Map(breadboard.placements.map((p) => [p.part, p] as const));
			for (const instance of app.schematic.instances) {
				const body = partBody(laid, placements.get(instance.id), instance);
				if (body && nearTable(body.bounds, laid.bounds)) {
					items.push({ id: instance.id, kind: 'part', bounds: body.bounds, z: 2, data: null, hit: body.hit });
				}
				for (const end of Object.values(placements.get(instance.id)?.legs ?? {})) {
					const at = endPoint(laid, end);
					if (at) points.push({ ...at, kind: 'pin', ownerId: instance.id });
				}
			}
			for (const jumper of breadboard.jumpers) {
				const path = jumperPath(laid, jumper);
				if (!path) continue;
				// In short pieces, so a long jumper indexes the cells along it, not the
				// rectangle it spans.
				let piece = 0;
				for (let i = 1; i < path.length; i++) {
					// Only the part near the table: a bend saved far away adds nothing.
					const kept = clipSegment(path[i - 1], path[i], nearRegion(laid.bounds));
					if (!kept) continue;
					const [a, b] = kept;
					const count = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / JUMPER_PIECE));
					for (let k = 0; k < count; k++) {
						const p = { x: a.x + ((b.x - a.x) * k) / count, y: a.y + ((b.y - a.y) * k) / count };
						const q = { x: a.x + ((b.x - a.x) * (k + 1)) / count, y: a.y + ((b.y - a.y) * (k + 1)) / count };
						const bounds = { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y) };
						const hit = (at: Point, tolerance: number) => segmentDistance(at, p, q) <= tolerance;
						items.push({ id: `${jumper.id}:${piece++}`, kind: 'jumper', bounds, z: 1, data: null, hit });
					}
				}
				for (const at of [path[0], path[path.length - 1]]) points.push({ ...at, kind: 'wire-end', ownerId: jumper.id });
			}
			// With the jumper tool in hand every hole is a place to start one, by finger too.
			if (jumping) for (const at of laid.holes.values()) points.push({ ...at, kind: 'junction' });
		}
		active.scene.replaceAll(items);
		active.snap.rebuild(points);
		active.invalidate('board', 'dynamic', 'overlay');
	});

	$effect(() => {
		void [app.hoverNet, faultNets, faultParts, compiled, selection, drawnText(app.schematic), app.boardMistakes, app.hoverMistake];
		editor?.invalidate('board', 'dynamic');
	});

	// Another circuit, by undo or anything else, has other nets: the hovered
	// hole's net index is from the old one, so it goes until the pointer moves.
	$effect(() => {
		void compiled;
		untrack(() => {
			if (!hovered) return;
			hovered = null;
			hoverVolts = null;
			app.hoverNet = null;
		});
	});

	// A board arrives whole, so it is fitted, as the schematic fits a drawing.
	$effect(() => {
		const active = editor;
		void app.arrivals;
		queueMicrotask(() => active?.fit());
	});

	$effect(() => {
		const active = editor;
		if (!active || typeof document === 'undefined' || !document.fonts) return;
		let alive = true;
		void document.fonts.load('12px "Geist Mono Variable"').then(() => {
			if (alive) active.invalidate('board', 'dynamic');
		});
		return () => (alive = false);
	});

	/** The run at the playhead, read once a frame: the 3D board reads the same. */
	const run = new BoardRun();

	$effect(() => {
		const active = editor;
		if (!active) return;
		if (!app.live) {
			untrack(() => {
				if (live) {
					live = null;
					active.invalidate('dynamic');
				}
				hoverVolts = null;
			});
			return;
		}
		let frame = 0;
		run.reset();
		const step = () => {
			const sampled = run.sample();
			if (sampled) {
				live = sampled;
				const net = hovered?.net ?? null;
				const volts = net === null ? undefined : sampled.netVoltage.get(net);
				const text = volts === undefined || sampled.floating.has(net!) ? null : formatWithUnit(volts, 'V');
				if (text !== hoverVolts) hoverVolts = text;
				active.invalidate('dynamic');
			} else {
				if (hoverVolts !== null) hoverVolts = null;
				if (live) {
					live = null;
					active.invalidate('dynamic');
				}
			}
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
		return () => {
			cancelAnimationFrame(frame);
			live = null;
			editor?.invalidate('dynamic');
		};
	});

	/** Whether the run note is drawing the eye: for a moment after an edit was refused, as on the schematic. */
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

	export function fitToContent() {
		editor?.fit();
	}

	/** Whether keys pressed now are somebody typing into a field. */
	function typingInto(target: HTMLElement | null): boolean {
		if (!target) return false;
		if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
		return target.tagName === 'INPUT';
	}

	function onKeyDown(event: KeyboardEvent) {
		const target = event.target as HTMLElement | null;
		if (typingInto(target)) return;
		if (event.ctrlKey || event.metaKey) {
			const key = event.key.toLowerCase();
			if (key === 'z' || key === 'y') {
				event.preventDefault();
				if (key === 'y' || event.shiftKey) app.redo();
				else app.undo();
			}
			return;
		}
		// The active tool gets first refusal: it may be mid-gesture, or turning a part in the hand.
		if (editor?.handleKeyDown(event)) {
			event.preventDefault();
			return;
		}
		if (event.altKey) return;
		switch (event.key) {
			case ' ':
				if (target?.closest('button, a[href], [role="button"]')) return;
				event.preventDefault();
				app.togglePlay();
				break;
			case 'f':
			case 'F':
				editor?.fit();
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
	<div class="host" bind:this={host} role="application" aria-label={t('Breadboard')}></div>
	{#if app.locked && !app.playerOnly}
		<p class="note" role="status" data-nudged={nudged ? '' : undefined}>{t('Running. Stop to edit.')}</p>
	{:else if note}
		<p class="note" role="status" data-testid="board-note">{inLanguage(note)}</p>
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
		background: var(--canvas-bg);
		overflow: hidden;
		touch-action: none;
		user-select: none;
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
