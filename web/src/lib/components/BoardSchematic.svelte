<script lang="ts">
	/**
	 * The schematic drawn from a breadboard (stage 2 of the breadboard design),
	 * a third client of the canvas editor. Looked at, never edited: a press picks
	 * a part for the inspector, and during a run holds a button or turns a knob.
	 *
	 * What runs is the board. The drawing's nets are numbered as the board's
	 * (`BoardDrawing.connectivity`), so the board's compile and run are drawn
	 * here as they are, and switching between the two views changes nothing but
	 * the picture.
	 *
	 * Wiring only, as in `Schematic.svelte`, whose drawing and live layer this
	 * reuses. The layout is `$lib/breadboard/schematic`, the tool
	 * `$lib/breadboard/drawn`.
	 */
	import { say, t } from '$lib/i18n';
	import { untrack } from 'svelte';
	import { CanvasEditor, type Painter } from '$lib/canvas';
	import { createAnimationState, forget } from '$lib/schematic/animate';
	import { isActuatedAt, isClosedAt } from '$lib/schematic/contacts';
	import { drawGrid, drawSchematic, readTheme, setCurrentTheme, type SchematicView, type Theme } from '$lib/schematic/draw';
	import { drawDynamic, tick, type DynamicView } from '$lib/schematic/dynamic';
	import { prepareFlow, rescale, sampleFlow, sampleIndexAt } from '$lib/schematic/flow';
	import { logicFamily } from '$lib/schematic/logic';
	import { burnoutsById } from '$lib/schematic/led';
	import { CONTACTS, GRID, SINGLE_CONTACTS } from '$lib/schematic/model';
	import { junctionDots } from '$lib/schematic/nets';
	import { buildSceneItems } from '$lib/schematic/scene';
	import { drawnText } from '$lib/schematic/appearance';
	import { createDrawnTool } from '$lib/breadboard/drawn';
	import type { BoardDrawing } from '$lib/breadboard/schematic';
	import { openAsSchematicAndReport } from '$lib/document';
	import { app, CANNOT_DRAW } from '$lib/state.svelte';
	import { Button } from '$lib/ui';

	let host = $state<HTMLDivElement | null>(null);
	let editor = $state.raw<CanvasEditor | null>(null);
	let theme: Theme | null = null;

	const drawing = $derived.by((): BoardDrawing | null => {
		const drawn = app.boardDrawing;
		return drawn && !('refused' in drawn) ? drawn : null;
	});
	const refused = $derived.by(() => {
		const drawn = app.boardDrawing;
		return drawn && 'refused' in drawn ? drawn.refused : null;
	});
	const junctions = $derived(drawing ? junctionDots(drawing.schematic) : []);
	const selectionSet = $derived(new Set(app.selection));
	const probeColours = $derived(
		app.live ? new Map(app.activeProbes.map((p) => [p.netIndex, p.colour] as const)) : new Map()
	);
	const faultNets = $derived(new Set(app.failure?.nets ?? []));
	const faultParts = $derived(new Set(app.failure?.parts ?? []));
	const burnoutMap = $derived(burnoutsById(app.burnouts));

	const tool = createDrawnTool({ drawing: () => drawing });
	const animation = createAnimationState();
	let dynamicView: DynamicView | null = null;
	/** Where each push button is drawn, by id: pressed or not, while a run is shown. */
	let switchStates = new Map<string, boolean>();

	/** The flow plan, once per run, from the drawing and the board's compile. */
	const flowContext = $derived.by(() => {
		void app.acquiring;
		const compiled = app.compiled;
		const drawn = drawing;
		const family = logicFamily(app.logicFamily);
		return untrack(() => {
			const run = app.result;
			if (!run || !drawn) return null;
			return prepareFlow(drawn.schematic, drawn.connectivity, compiled.names, run, family, compiled.portFlow);
		});
	});

	function view(): SchematicView | null {
		if (!drawing || !theme) return null;
		return {
			schematic: drawing.schematic,
			theme,
			selection: selectionSet,
			hoverNet: app.hoverNet,
			netOfPoint: drawing.connectivity.netOfPoint,
			probeColours,
			switchStates,
			junctions,
			faultNets,
			faultParts
		};
	}

	/** Which contacts conduct at an instant, as the engine has them: for which nets float. */
	function closedSwitchesAt(time: number): Set<string> {
		const closed = new Set<string>();
		for (const instance of app.schematic.instances) {
			if (SINGLE_CONTACTS.has(instance.kind) && isClosedAt(instance, time, app.operationsOf(instance.id))) {
				closed.add(instance.id);
			}
		}
		return closed;
	}

	/** Where each contact is drawn at an instant, or at rest with none; whether any moved. */
	function trackSwitches(time: number | null): boolean {
		let changed = false;
		const next = new Map<string, boolean>();
		if (time !== null) {
			for (const instance of app.schematic.instances) {
				if (CONTACTS.has(instance.kind)) next.set(instance.id, isActuatedAt(instance, time, app.operationsOf(instance.id)));
			}
		}
		if (next.size !== switchStates.size) changed = true;
		for (const [id, closed] of next) if (switchStates.get(id) !== closed) changed = true;
		switchStates = next;
		return changed;
	}

	$effect(() => {
		if (!host) return;
		theme = readTheme(host);
		setCurrentTheme(theme);
		const created = new CanvasEditor(host, {
			layers: ['grid', 'schematic', 'dynamic', 'overlay'],
			overlayLayer: 'overlay',
			gridSize: GRID,
			hitTolerance: 7,
			render: {
				grid: (painter: Painter, e: CanvasEditor) => drawGrid(painter, theme!, GRID, e.visibleBounds),
				schematic: (painter: Painter, e: CanvasEditor) => {
					const shown = view();
					if (shown) drawSchematic(painter, shown, e.visibleBounds);
				},
				dynamic: (painter: Painter, e: CanvasEditor) => {
					if (dynamicView) drawDynamic(painter, dynamicView, e.visibleBounds);
				},
				overlay: () => {}
			}
		});
		created.viewport.limits = { minScale: 0.15, maxScale: 6 };
		created.setTool(tool);
		editor = created;
		// The console's handle, as the other two views have it.
		if (import.meta.env.DEV) {
			(window as unknown as Record<string, unknown>).__repath = {
				editor: created,
				app,
				get drawing() {
					return drawing;
				}
			};
		}
		return () => {
			created.destroy();
			editor = null;
			const handle = window as unknown as Record<string, { editor?: unknown } | undefined>;
			if (import.meta.env.DEV && handle.__repath?.editor === created) delete handle.__repath;
		};
	});

	// The scene is the drawing's; a new drawing is fitted when it is the first, or when the board changes whole.
	let fitted = false;
	$effect(() => {
		const active = editor;
		const drawn = drawing;
		if (!active) return;
		active.scene.replaceAll(drawn ? buildSceneItems(drawn.schematic) : []);
		active.invalidate('schematic', 'dynamic', 'overlay');
		if (drawn && !fitted) {
			fitted = true;
			queueMicrotask(() => active.fit());
		}
	});

	// Nothing is placed or wired here: a part still in the hand is put down.
	$effect(() => {
		if (app.tool.mode !== 'select') untrack(() => (app.tool = { mode: 'select' }));
	});

	$effect(() => {
		void app.arrivals;
		const active = editor;
		queueMicrotask(() => active?.fit());
	});

	$effect(() => {
		void [selectionSet, probeColours, app.hoverNet, app.symbolStandard, faultNets, faultParts];
		void drawnText(app.schematic);
		editor?.invalidate('schematic');
	});

	$effect(() => {
		const active = editor;
		if (!active || typeof document === 'undefined' || !document.fonts) return;
		let live = true;
		void document.fonts.load('12px "Geist Mono Variable"').then(() => {
			if (live) active.invalidate('schematic', 'dynamic', 'overlay');
		});
		return () => (live = false);
	});

	// The live layer, as on the schematic: once per frame while a run is shown.
	$effect(() => {
		const active = editor;
		if (!active) {
			dynamicView = null;
			return;
		}
		if (!app.live) {
			untrack(() => {
				forget(animation);
				if (trackSwitches(null)) active.invalidate('schematic');
				if (dynamicView) {
					dynamicView = null;
					active.invalidate('dynamic');
				}
			});
			return;
		}
		let frame = 0;
		let lastPlayback: number | null = null;
		const step = () => {
			const context = flowContext;
			const drawn = drawing;
			const moved = lastPlayback === null ? 0 : app.playbackTime - lastPlayback;
			const run = app.result;
			if (context && drawn && run && app.analysis === 'transient' && app.live) {
				const index = sampleIndexAt(run.time, app.playbackTime);
				const jumped = lastPlayback === null || app.playbackTime < lastPlayback;
				const since = jumped ? index : sampleIndexAt(run.time, lastPlayback!);
				rescale(context, run, sampleIndexAt(run.time, app.playbackTime - app.stopTime), index);
				const flow = sampleFlow(context, run, index, since);
				const closed = closedSwitchesAt(app.playbackTime);
				dynamicView = {
					schematic: drawn.schematic,
					frame: flow,
					context,
					animation,
					netOfPoint: drawn.connectivity.netOfPoint,
					junctions,
					showVoltage: app.showVoltage,
					showCurrent: app.showCurrent,
					showLight: app.showLight,
					showValues: app.showValues,
					running: app.playing,
					time: app.playbackTime,
					stopTime: app.stopTime,
					burnouts: burnoutMap,
					displays: app.lcdHistory,
					matrices: app.matrixHistory,
					buzzers: app.buzzerTracks,
					servos: app.servoHistory,
					ink: theme!.symbol,
					floating: new Set([...app.compiled.floatingAt(closed), ...flow.netUndriven]),
					selection: selectionSet,
					selectionColour: theme!.selection
				};
				if (jumped) forget(animation);
				const multiple = typeof app.playbackSpeed === 'number' ? app.playbackSpeed : 1;
				tick(dynamicView, (moved / Math.max(app.playbackRate, 1e-9)) * multiple);
				active.invalidate('dynamic');
				if (trackSwitches(app.playbackTime)) active.invalidate('schematic');
			} else if (dynamicView) {
				dynamicView = null;
				active.invalidate('dynamic');
			}
			lastPlayback = app.playbackTime;
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
		return () => {
			cancelAnimationFrame(frame);
			// Cleared and repainted here: the branch for no run sees no view left to clear.
			dynamicView = null;
			editor?.invalidate('dynamic');
			if (trackSwitches(null)) editor?.invalidate('schematic');
		};
	});

	export function fitToContent() {
		editor?.fit();
	}

	/** Whether keys pressed now are somebody typing into a field. */
	function typingInto(target: HTMLElement | null): boolean {
		if (!target) return false;
		if (target.isContentEditable) return true;
		return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
	}

	function onKeyDown(event: KeyboardEvent) {
		const target = event.target as HTMLElement | null;
		if (typingInto(target) || target?.closest('button, a[href], [role="button"], [role="tab"], [role="menuitem"]')) return;
		if (event.ctrlKey || event.metaKey) {
			const key = event.key.toLowerCase();
			if (key === 'z' || key === 'y') {
				event.preventDefault();
				if (key === 'y' || event.shiftKey) app.redo();
				else app.undo();
			}
			return;
		}
		if (editor?.handleKeyDown(event)) {
			event.preventDefault();
			return;
		}
		if (event.altKey) return;
		switch (event.key) {
			case ' ':
				event.preventDefault();
				app.togglePlay();
				break;
			case 'f':
			case 'F':
				editor?.fit();
				break;
		}
	}
</script>

<svelte:window onkeydown={onKeyDown} />

<div class="stage">
	<div class="host" bind:this={host} role="application" aria-label={t('Schematic of the board')}></div>
	<div class="actions">
		<Button
			size="sm"
			class="h-6.5"
			disabled={app.locked || app.running || refused !== null}
			onclick={() => openAsSchematicAndReport(app)}
			title={t('Replace the board with this schematic. Ctrl+Z restores the board.')}
		>
			{t('Open as schematic')}
		</Button>
	</div>
	{#if refused}
		<p class="note" role="status">{say(CANNOT_DRAW)}</p>
	{:else}
		<p class="note" role="status">{t('Read only. Edit on the board.')}</p>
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

	/* Over the canvas's top right corner, opposite the view switch. */
	.actions {
		position: absolute;
		top: 0.5rem;
		inset-inline-end: 0.5rem;
		z-index: 1;
	}

	.note {
		position: absolute;
		left: 50%;
		bottom: 0.75rem;
		transform: translateX(-50%);
		margin: 0;
		padding: 0.2rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--raised);
		color: var(--label-dim);
		font-size: var(--text-2xs);
		white-space: nowrap;
		pointer-events: none;
	}
</style>
