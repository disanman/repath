<script lang="ts">
	/**
	 * One circuit, live, inside somebody else's page.
	 *
	 * Made for an iframe: `/embed#<circuit>`, with the same fragment a share
	 * link has. It is run and operated, never edited. It keeps nothing in the
	 * browser, and it neither sends messages to the page around it nor listens
	 * for any. The address is the whole of its interface: see docs/embed.md.
	 */
	import { ChartLine, ExternalLink, Pause, Play, RotateCcw, Volume2, VolumeX } from '@lucide/svelte';
	import { onMount, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import Breadboard from '$lib/components/Breadboard.svelte';
	import Schematic from '$lib/components/Schematic.svelte';
	import Scope from '$lib/components/Scope.svelte';
	import { embedOptions } from '$lib/embed';
	import { ensureEngine } from '$lib/engine';
	import { t } from '$lib/i18n';
	import { BUZZER_KIND } from '$lib/schematic/buzzer';
	import { OPERABLE, knobOf } from '$lib/schematic/model';
	import { decodeCircuit } from '$lib/share';
	import { app } from '$lib/state.svelte';
	import { Button, Pressable } from '$lib/ui';
	import { formatWithUnit } from '$lib/units';

	app.playerOnly = true;

	const options = embedOptions(new URLSearchParams(location.search));

	/** The circuit's fragment, `#` included, for the link to the app. */
	let fragment = $state('');
	let opened = $state(false);
	let refused = $state<string | null>(null);
	let scopeOpen = $state(options.scope);
	/** Whether any of this page is on screen, wherever the page around it is scrolled to. */
	let visible = $state(false);
	/** Waiting to be seen: a run that was going when it was scrolled away, or one asked for in the address. */
	let waiting = $state(options.run);
	/** Asked to run, and the engine is still loading. */
	let loading = $state(false);
	/** Counts the circuits this frame was pointed at. What was asked of an earlier one is dropped. */
	let turn = 0;

	const transient = $derived(app.analysis === 'transient');
	const started = $derived(transient ? app.acquiring !== null : app.acResult !== null || app.dcResult !== null);
	const audible = $derived(app.schematic.instances.some((instance) => instance.kind === BUZZER_KIND));
	const problem = $derived(app.error ? (app.failure?.message ?? app.error) : (app.circuit.errors[0] ?? null));
	/** A sweep has nothing to show but its plot. */
	const plotted = $derived(scopeOpen || !transient);

	async function open() {
		const mine = ++turn;
		fragment = location.hash;
		opened = false;
		refused = null;
		// Its buttons are about to go, so the run goes with them.
		app.reset();
		try {
			if (fragment.length < 3) throw new Error(t('The address has no circuit in it.'));
			const circuit = await decodeCircuit(fragment);
			if (mine !== turn) return;
			app.loadShared(circuit);
			opened = true;
		} catch (cause) {
			if (mine !== turn) return;
			refused = cause instanceof Error ? cause.message : String(cause);
		}
	}

	onMount(() => {
		void open();
		// The page around it can point the same frame at another circuit.
		const followed = () => {
			waiting = options.run;
			void open();
		};
		window.addEventListener('hashchange', followed);
		return () => window.removeEventListener('hashchange', followed);
	});

	let page = $state<HTMLElement | null>(null);
	$effect(() => {
		if (!page) return;
		// With no root named, what counts is the part of the reader's screen this is on.
		const seen = new IntersectionObserver((entries) => (visible = entries[entries.length - 1].isIntersecting));
		seen.observe(page);
		return () => seen.disconnect();
	});

	// Nothing is solved for a circuit nobody is looking at.
	$effect(() => {
		if (!visible && app.playing) {
			untrack(() => app.stop());
			waiting = true;
		} else if (visible && waiting && opened && !app.running && !loading) {
			waiting = false;
			untrack(() => void play());
		}
	});

	async function play() {
		if (app.playing) return app.stop();
		const mine = turn;
		loading = true;
		// If it cannot load, the run says so.
		await ensureEngine().catch(() => {});
		loading = false;
		// The page may have changed the circuit or scrolled it away meanwhile.
		if (mine !== turn) return;
		if (!visible) waiting = true;
		else if (transient) app.togglePlay();
		else void app.run();
	}

	// A knob turned during a run goes into it, as it does in the editor.
	$effect(() => {
		if (!app.live) return;
		void app.netlistSignature;
		untrack(() => app.retuneLive());
	});

	/** Fingers on the drawing now. */
	let fingers = 0;
	/** Whether the press under way took hold of a switch, a button or a knob. */
	const holding = () => app.pressing || app.selectedInstances.some((part) => OPERABLE.has(part.kind) || knobOf(part));

	/**
	 * What of the pointer reaches the drawing.
	 *
	 * The page around it scrolls, and an iframe that takes the wheel or the
	 * finger stops it dead. So one finger is the page's unless it is on a
	 * control, and two fingers zoom. The wheel is the page's unless Ctrl is
	 * held, over the scope too.
	 */
	$effect(() => {
		const element = page;
		if (!element) return;
		const wheel = (event: WheelEvent) => {
			if (!event.ctrlKey && !event.metaKey) event.stopPropagation();
		};
		element.addEventListener('wheel', wheel, { capture: true, passive: true });
		return () => element.removeEventListener('wheel', wheel, true);
	});

	let stage = $state<HTMLElement | null>(null);
	$effect(() => {
		const element = stage;
		if (!element) return;
		const down = (event: PointerEvent) => {
			if (event.pointerType === 'touch') fingers++;
			// Emptied before the tool sees the press, so a part picked now was picked by it.
			app.selection = [];
		};
		const up = (event: PointerEvent) => {
			if (event.pointerType === 'touch') fingers = Math.max(0, fingers - 1);
			// Nothing here says anything about a picked part.
			queueMicrotask(() => (app.selection = []));
		};
		const move = (event: PointerEvent) => {
			const pressed = event.buttons === 1 && !event.altKey;
			if (pressed && fingers < 2 && !holding()) event.stopPropagation();
		};
		const touch = (event: TouchEvent) => {
			if (event.touches.length > 1 || holding()) event.preventDefault();
		};
		element.addEventListener('pointerdown', down, true);
		element.addEventListener('pointermove', move, true);
		element.addEventListener('pointerup', up, true);
		element.addEventListener('pointercancel', up, true);
		element.addEventListener('touchstart', touch, { capture: true, passive: false });
		return () => {
			element.removeEventListener('pointerdown', down, true);
			element.removeEventListener('pointermove', move, true);
			element.removeEventListener('pointerup', up, true);
			element.removeEventListener('pointercancel', up, true);
			element.removeEventListener('touchstart', touch, true);
		};
	});
</script>

<svelte:head>
	<title>repath circuit</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="embed" bind:this={page} data-embed>
	{#if refused}
		<p class="refused" role="alert">{t('Cannot open this circuit. {reason}', { reason: refused })}</p>
	{:else if opened}
		<div class="stage" bind:this={stage}>
			{#if app.breadboard}<Breadboard />{:else}<Schematic />{/if}
			{#if !started && !app.error}
				<Pressable class="start" onclick={() => void play()} disabled={app.running || loading} aria-label={t('Run the circuit')}>
					<Play class="size-7 fill-current" />
				</Pressable>
			{/if}
		</div>
		{#if plotted}
			<div class="plot">
				<ul class="legend" aria-label={t('Signals')}>
					{#each app.activeProbes as probe (probe.key)}
						<li style:color={probe.colour}>{probe.label}</li>
					{/each}
				</ul>
				<Scope bare />
			</div>
		{/if}
		{#if problem}<p class="problem" role="alert">{problem}</p>{/if}
	{/if}

	<footer>
		{#if opened}
			<Button
				variant="primary"
				active={app.playing}
				class="bar"
				pending={app.running || loading}
				onclick={() => void play()}
				title={app.playing ? t('Pause (Space)') : t('Run (Space)')}
				aria-label={app.playing ? t('Pause') : t('Run')}
			>
				{#if app.playing}<Pause class="fill-current" />{:else}<Play class="fill-current" />{/if}
			</Button>
			{#if transient}
				<Button
					variant="ghost"
					class="bar"
					disabled={!started}
					onclick={() => void app.run()}
					title={t('Run from the start')}
					aria-label={t('Run from the start')}
				>
					<RotateCcw />
				</Button>
				<Button
					variant="ghost"
					class="bar"
					active={scopeOpen}
					aria-pressed={scopeOpen}
					onclick={() => (scopeOpen = !scopeOpen)}
					title={t('Scope')}
					aria-label={t('Scope')}
				>
					<ChartLine />
				</Button>
				{#if audible}
					<Button
						variant="ghost"
						class="bar"
						active={app.soundOn}
						aria-pressed={app.soundOn}
						onclick={() => void app.setSound(!app.soundOn)}
						title={t('Sound')}
						aria-label={t('Sound')}
					>
						{#if app.soundOn}<Volume2 />{:else}<VolumeX />{/if}
					</Button>
				{/if}
				<span class="time">{started ? formatWithUnit(app.playbackTime, 's', 3) : ''}</span>
			{/if}
		{/if}
		<a href="{resolve('/')}{fragment}" target="_blank" rel="noopener noreferrer">
			{t('Open in repath')} <ExternalLink class="size-3" />
		</a>
	</footer>
</div>

<style>
	/* The app keeps its scroll to itself. Here what this page does not use goes on to the page around it. */
	:global(html:has(.embed)),
	:global(html:has(.embed) body) {
		overscroll-behavior: auto;
	}

	.embed {
		display: flex;
		flex-direction: column;
		height: 100vh;
		height: 100dvh;
		background: var(--canvas-bg);
		color: var(--text);
	}

	.stage {
		position: relative;
		flex: 3 1 0;
		min-height: 0;
	}

	/* A finger scrolls the page around this one; `touchstart` keeps the ones on a control. */
	.stage :global(.host) {
		touch-action: pan-x pan-y;
	}

	.stage :global(.start) {
		position: absolute;
		inset: 0;
		display: grid;
		place-content: center;
		border: none;
		background: none;
		color: var(--accent-text);
		cursor: pointer;
		outline: none;
	}

	.stage :global(.start svg) {
		box-sizing: content-box;
		padding: 0.9rem;
		border-radius: 999px;
		background: var(--accent);
		box-shadow: var(--shadow-drawer);
	}

	.stage :global(.start:focus-visible svg) {
		outline: 2px solid var(--text);
		outline-offset: 2px;
	}

	.plot {
		position: relative;
		flex: 2 1 0;
		min-height: 0;
		border-top: 1px solid var(--border);
	}

	.plot :global(canvas) {
		touch-action: pan-y;
	}

	.legend {
		position: absolute;
		top: 0.25rem;
		left: 4.25rem;
		right: 0.75rem;
		/* It names the traces, and the plot is not mirrored. */
		direction: ltr;
		z-index: 1;
		display: flex;
		/* One line: a second one covers the top of the axis. */
		overflow: hidden;
		white-space: nowrap;
		gap: 0 0.75rem;
		margin: 0;
		padding: 0;
		list-style: none;
		font-family: var(--font-mono);
		font-size: var(--text-3xs);
		pointer-events: none;
	}

	.problem,
	.refused {
		margin: 0;
		font-size: var(--text-2xs);
	}

	.problem {
		padding: 0.35rem 0.75rem;
		box-shadow: inset 3px 0 0 var(--danger);
		background: color-mix(in srgb, var(--danger) 12%, var(--panel-bg));
	}

	.refused {
		flex: 1;
		display: grid;
		place-content: center;
		padding: 1rem;
		text-align: center;
		color: var(--label-dim);
	}

	footer {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.25rem 0.5rem;
		border-top: 1px solid var(--border);
		background: var(--panel-bg);
		font-size: var(--text-2xs);
	}

	footer :global(.bar) {
		width: 2.25rem;
		padding-inline: 0;
	}

	@media (pointer: coarse) {
		footer :global(.bar) {
			width: 2.75rem;
			height: 2.5rem;
		}
	}

	.time {
		padding-inline-start: 0.4rem;
		font-family: var(--font-mono);
		color: var(--label-dim);
	}

	footer a {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		margin-inline-start: auto;
		padding: 0.4rem;
		color: var(--label-dim);
		text-decoration: none;
		white-space: nowrap;
	}

	footer a:hover {
		color: var(--text);
	}
</style>
