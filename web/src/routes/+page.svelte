<script lang="ts">
	import Inspector from '$lib/components/inspector/Inspector.svelte';
	import Sidebar from '$lib/components/palette/Sidebar.svelte';
	import Playback from '$lib/components/Playback.svelte';
	import Breadboard from '$lib/components/Breadboard.svelte';
	import BoardSchematic from '$lib/components/BoardSchematic.svelte';
	import Schematic from '$lib/components/Schematic.svelte';
	import Scope from '$lib/components/Scope.svelte';
	import Toolbar from '$lib/components/toolbar/Toolbar.svelte';
	import CommandPalette from '$lib/commands/CommandPalette.svelte';
	import { say, t, tc } from '$lib/i18n';
	import { Button, Pressable, Splitter, Toaster } from '$lib/ui';
	import { untrack } from 'svelte';
	import { ensureEngine } from '$lib/engine';
	import {
		Autosaver,
		chooseStart,
		draftLock,
		heldDrafts,
		newDraftId,
		openDraftStore,
		staleDrafts,
		unsavedNotice,
		type DraftRecord,
		type DraftStore
	} from '$lib/draft';
	import { board3d, wants3d } from '$lib/breadboard/render.svelte';
	import { PANEL_LIMITS, layout, type Panel } from '$lib/layout.svelte';
	import { decodeCircuit, shareUrl } from '$lib/share';
	import { app } from '$lib/state.svelte';
	import { DRAWER_QUERY, drawerClosed } from '$lib/drawers';

	let schematic = $state<{ fitToContent(): void } | null>(null);

	/** The board in 3D, while it is the one shown: it frames the board, and takes the camera presets. */
	let stage3d = $state<{ fitToContent(): void; preset(preset: 'top' | 'angle' | 'low' | 'fit'): void } | null>(null);
	/**
	 * Whether the 3D board is the one drawn. It is asked for only when a board
	 * is to be shown in 3D; the flat board is shown while it is on its way, and
	 * is not swapped out from under a press.
	 */
	let shown3d = $state(false);
	let pressing = $state(false);
	const asks3d = $derived(wants3d(app, () => board3d.probe));
	$effect(() => {
		if (!asks3d) {
			shown3d = false;
			return;
		}
		board3d.load();
		if (board3d.view && !pressing) shown3d = true;
	});
	// On the window: a press that began on the canvas can end anywhere.
	$effect(() => {
		const released = () => (pressing = false);
		window.addEventListener('pointerup', released, true);
		window.addEventListener('pointercancel', released, true);
		return () => {
			window.removeEventListener('pointerup', released, true);
			window.removeEventListener('pointercancel', released, true);
		};
	});
	// One name for whichever is drawn, for Fit.
	$effect(() => {
		if (stage3d) schematic = stage3d;
	});
	/**
	 * Which side panel is out, on a screen too narrow to keep both open.
	 *
	 * On a phone the palette and the inspector slide over the drawing rather
	 * than sitting beside it, one at a time, and go back when a part is picked:
	 * the next thing after choosing a part is tapping the drawing, and the panel
	 * would be covering it.
	 */
	let panel = $state<'parts' | 'details' | null>(null);
	/** Whether the command palette is open. */
	let finding = $state(false);

	/** Whether the side panels are drawers: see `drawerClosed`. */
	let narrow = $state(false);
	$effect(() => {
		const query = window.matchMedia(DRAWER_QUERY);
		narrow = query.matches;
		const follow = (event: MediaQueryListEvent) => (narrow = event.matches);
		query.addEventListener('change', follow);
		return () => query.removeEventListener('change', follow);
	});

	$effect(() => {
		if (app.tool.mode !== 'select') panel = null;
	});
	// An example opened from the drawer is there to be looked at.
	$effect(() => {
		void app.arrivals;
		panel = null;
	});
	// A sketch stopped by the debugger is shown in the details, which can be put away.
	$effect(() => {
		if (app.debugger?.stops) panel = 'details';
	});

	/** The name of this tab's draft, kept where a reload of the same tab finds it. */
	const TAB_DRAFT_KEY = 'repath.draft';

	function tabDraft(): string | null {
		try {
			return sessionStorage.getItem(TAB_DRAFT_KEY);
		} catch {
			return null;
		}
	}

	function setTabDraft(id: string) {
		try {
			sessionStorage.setItem(TAB_DRAFT_KEY, id);
		} catch {
			// Without it a reload still finds the newest draft, which is usually this one.
		}
	}

	/**
	 * Hold a draft for as long as this tab is open, or say that another tab does.
	 *
	 * Two tabs writing one draft would each overwrite the other's work on every
	 * change, so a tab that finds its draft taken — a duplicated tab, the app
	 * opened twice — carries on from it under a new name instead.
	 */
	function claim(id: string): Promise<boolean> {
		if (typeof navigator === 'undefined' || !navigator.locks) return Promise.resolve(true);
		return new Promise((resolve) => {
			navigator.locks
				.request(draftLock(id), { ifAvailable: true }, (lock) => {
					resolve(lock !== null);
					return lock ? new Promise<void>(() => {}) : undefined;
				})
				.catch(() => resolve(true));
		});
	}

	let saver: Autosaver | null = null;
	/** Which arrival the draft being written belongs to; a new one starts a new draft. */
	let draftArrivals = -1;
	/** Where the next whole circuit to arrive came from, for the draft it starts. */
	let arrivingFrom = '';
	/** A link that was followed but set aside for a newer draft of it, to open on request. */
	let linkBehind = $state<string | null>(null);

	/** Drop a fragment that no longer describes what is on screen, keeping the router's history state. */
	function forgetLink() {
		if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);
	}

	async function openLink(hash: string): Promise<boolean> {
		try {
			arrivingFrom = hash;
			app.loadShared(await decodeCircuit(hash));
			return true;
		} catch (cause) {
			arrivingFrom = '';
			// A notice, not an error: someone who followed a link needs to be told
			// that what they are looking at is not what they were sent.
			const why = cause instanceof Error ? cause.message : String(cause);
			app.notice = t('Could not read the link. This is not the circuit from the link. {reason}', { reason: why });
			return false;
		}
	}

	async function start(store: DraftStore | null) {
		const records: DraftRecord[] = store ? await store.all().catch(() => []) : [];
		const hash = location.hash.length > 2 ? location.hash : '';
		const choice = chooseStart(records, tabDraft(), hash);

		let resumed: DraftRecord | null = null;
		if (choice.kind === 'draft') {
			try {
				app.restoreDraft(JSON.parse(choice.record.doc));
				resumed = choice.record;
				if (choice.over) {
					linkBehind = choice.over;
					app.notice =
						t('This is the circuit from the link, with your later changes.');
				}
			} catch (cause) {
				// A draft this build cannot read is left where it is, not deleted: a
				// newer build may well read it. Fall through as though there were none.
				console.warn('The saved draft could not be restored.', cause);
			}
		}
		let origin = resumed?.origin ?? '';
		if (!resumed && hash) origin = (await openLink(hash)) ? hash : '';

		if (!store) {
			// Said after whatever was opened, which clears notices as it loads: the
			// person needs to know before they put an hour into it.
			app.notice ??= unsavedNotice();
			return;
		}
		const id = resumed && (await claim(resumed.id)) ? resumed.id : newDraftId();
		if (id !== resumed?.id) await claim(id);
		setTabDraft(id);
		draftArrivals = app.arrivals;
		arrivingFrom = '';
		saver = new Autosaver(
			store,
			{
				id,
				origin,
				edited: resumed?.edited ?? false,
				// As this build writes it, not as it was stored: a draft kept by an older
				// build would otherwise look edited the first time it is written again.
				doc: id === resumed?.id ? JSON.stringify(app.draft()) : null
			},
			{
				onError: () => {
					app.notice = unsavedNotice();
				},
				isEmpty: (doc) => {
					const draft = doc as ReturnType<typeof app.draft>;
					return draft.editor.levels.length === 0 && draft.schematic.instances.length === 0;
				}
			}
		);
		// Never another open tab's draft, however old: it is where that tab's next
		// change goes.
		const held = await heldDrafts();
		const stale = staleDrafts(records, new Set([id, ...held]), (doc) => app.readsDraft(doc));
		for (const old of stale) void store.remove(old).catch(() => {});
		saverReady = true;
	}

	$effect(() => {
		// The drawing does not wait for the engine. Restoring a draft or opening a
		// link needs nothing from it, and waiting meant that an engine which failed
		// to load took the link and the saved work down with it, unexplained.
		// Nothing simulates until it is asked to, either: opening on a circuit that
		// is already running gives no moment to look at it before it moves.
		const started = openDraftStore()
			.then(start)
			.catch((cause) => {
				const why = cause instanceof Error ? cause.message : String(cause);
				app.notice = t('Could not open your saved work. {reason}', { reason: why });
			});
		ensureEngine().catch(
			async (cause) => {
				// After the start, which clears notices as it loads.
				await started;
				const why = cause instanceof Error ? cause.message : String(cause);
				app.notice = t('Could not load the simulation engine. Reload the page. {reason}', { reason: why });
			}
		);
	});

	/**
	 * Write the work down as it changes.
	 *
	 * A whole circuit arriving — an example, a file, a link — starts a new
	 * draft rather than overwriting the one on screen, which was somebody's
	 * work. And it drops the old link from the address bar, which described
	 * the circuit that just left.
	 */
	let saverReady = $state(false);
	$effect(() => {
		if (!saverReady || !saver) return;
		const arrivals = app.arrivals;
		const doc = app.draft();
		if (arrivals !== draftArrivals) {
			draftArrivals = arrivals;
			const id = newDraftId();
			void claim(id);
			setTabDraft(id);
			saver.fork(id, arrivingFrom, doc);
			linkBehind = null;
			if (!arrivingFrom) forgetLink();
			arrivingFrom = '';
			return;
		}
		saver.schedule(doc);
	});

	$effect(() => {
		// The debounce is for drags; leaving the page is not the moment to wait.
		const flush = () => void saver?.flush();
		const hidden = () => {
			if (document.visibilityState === 'hidden') flush();
		};
		// A link pasted into this tab's address bar changes only the fragment,
		// which does not reload the page; it is still a circuit being opened.
		const followed = () => {
			if (location.hash.length > 2 && location.hash !== saver?.origin) void openLink(location.hash);
		};
		window.addEventListener('pagehide', flush);
		document.addEventListener('visibilitychange', hidden);
		window.addEventListener('hashchange', followed);
		return () => {
			window.removeEventListener('pagehide', flush);
			document.removeEventListener('visibilitychange', hidden);
			window.removeEventListener('hashchange', followed);
		};
	});

	/**
	 * Keep the results in step with the circuit, once there are results.
	 *
	 * Only after a deliberate Run — before that the scope is empty on purpose —
	 * and only when the netlist really differs, since the drawing changes on every
	 * frame of a drag while the circuit it describes usually does not.
	 *
	 * Debounced, or turning a value with the arrow keys would queue a simulation
	 * per keystroke and the answers would arrive behind the input.
	 */
	let lastSignature = '';
	/** Whether the effect below has seen the results live, so it knows the run they started from. */
	let wasLive = false;
	let pending: ReturnType<typeof setTimeout> | undefined;

	$effect(() => {
		// `live` first: the signature is the whole netlist as text, and reading it
		// while nothing is running cost a stringify on every frame of every drag.
		if (!app.live) {
			wasLive = false;
			return;
		}
		const signature = app.netlistSignature;
		// Run was just pressed: that run is of this circuit.
		if (!wasLive) {
			wasLive = true;
			lastSignature = signature;
			return;
		}
		if (signature === lastSignature) return;
		// A value turned under a running circuit goes in at the instant the sweep
		// has reached, straight away and without the debounce: the run carries
		// on, and a knob being dragged is followed rather than replayed.
		if (!app.running && untrack(() => app.retuneLive())) {
			clearTimeout(pending);
			lastSignature = signature;
			return;
		}

		const rerun = () => {
			if (!app.live) return;
			// A run still starting — the first one waits for the engine to load —
			// is waited for rather than skipped, or this edit would never be run.
			if (app.running) {
				pending = setTimeout(rerun, 120);
				return;
			}
			lastSignature = app.netlistSignature;
			// A different circuit is a different run: the samples on screen were
			// solved for the old one, and carrying them over would be a chart of two
			// circuits spliced together. So a sweep that is going starts again from
			// zero — which is also why operating a switch deliberately does not come
			// through here — and one that was stopped is put away: `followEdit`.
			app.followEdit();
		};
		clearTimeout(pending);
		pending = setTimeout(rerun, 120);

		return () => clearTimeout(pending);
	});

	/**
	 * Put the circuit in a link and make the draft continue that link.
	 *
	 * The address bar is left alone: sharing is handing a copy to somebody
	 * else, and rewriting the page's own URL under the user's hands for it was
	 * a side effect nobody asked for.
	 */
	async function share(): Promise<string> {
		const url = await shareUrl(app.toDocument(), new URL(location.href));
		// The draft now continues this link, so opening the link again in this
		// browser finds the draft with whatever was changed since.
		void saver?.setOrigin(new URL(url).hash, app.draft());
		return url;
	}
</script>

<svelte:head>
	<title>{t('repath — free circuit simulator')}</title>
	<!-- The description is in app.html, with the link-preview tags. -->
</svelte:head>

{#snippet splitter(which: Panel, grow: 'right' | 'left' | 'up', label: string)}
	<Splitter
		size={layout[which]}
		{grow}
		min={PANEL_LIMITS[which].min}
		max={PANEL_LIMITS[which].max}
		initial={PANEL_LIMITS[which].initial}
		{label}
		onResize={(size) =>
			// The scope may not take the whole window, however tall the limit says.
			layout.resize(which, which === 'scope' ? Math.min(size, window.innerHeight * 0.7) : size)}
		onCommit={() => layout.save()}
		class="narrow:hidden"
	/>
{/snippet}

<!--
	First in the tab order, shown only when it has the focus: the palette is
	a hundred-odd buttons, and a keyboard user had to go through every one of
	them to reach the drawing and the inspector beside it.
-->
<!--
	The focus is moved by hand rather than by following `#drawing`: the address
	bar's hash is where a shared circuit travels, and a stray `#drawing` there
	would be read as a link at the next reload.
-->
<a
	class="skip-link"
	href="#drawing"
	onclick={(event) => {
		event.preventDefault();
		document.getElementById('drawing')?.focus();
	}}>{t('Skip to the canvas')}</a
>


<div
	class="app"
	class:scope-folded={!layout.scopeOpen}
	style:--left-width="{layout.left}px"
	style:--right-width="{layout.right}px"
	style:--scope-height="{layout.scope}px"
>
	<div class="top"><Toolbar {share} onFind={() => (finding = true)} /></div>

	{#if app.notice}
		<div class="banner warn" role="alert">
			{say(app.notice)}
			{#if linkBehind}
				<Pressable
					class="link-behind"
					onclick={async () => {
						const hash = linkBehind!;
						linkBehind = null;
						if (await openLink(hash)) app.notice = null;
					}}
				>
					{t('Open the original link')}
				</Pressable>
			{/if}
			<Pressable
				class="dismiss"
				onclick={() => {
					app.notice = null;
					linkBehind = null;
				}}
				aria-label={t('Dismiss')}>×</Pressable
			>
		</div>
	{:else if app.error}
		<div class="banner error" role="alert" title={app.failure ? say(app.error) : undefined}>
			<strong>{t('Could not simulate.')}</strong>
			{say(app.failure?.message ?? app.error)}
		</div>
	{:else if app.circuit.errors.length > 0}
		<div class="banner warn" role="status">{say(app.circuit.errors[0])}</div>
	{/if}

	<main>
		<aside class="left" class:open={panel === 'parts'} inert={drawerClosed(narrow, panel, 'parts')}>
			<Sidebar />
			{@render splitter('left', 'right', t('Resize the parts panel'))}
		</aside>
		<section
			class="canvas"
			id="drawing"
			tabindex="-1"
			aria-label={t('Canvas')}
			onpointerdowncapture={() => (pressing = true)}
		>
			<!--
				A circuit built on a breadboard is shown on it, and compiled from it,
				or as the schematic drawn from it, which is only looked at.
			-->
			{#if app.breadboard && app.depth === 0}
				{#if app.boardView === 'schematic'}
					<BoardSchematic bind:this={schematic} />
				{:else if shown3d && board3d.view}
					{@const Board3D = board3d.view}
					<Board3D bind:this={stage3d} onLost={() => board3d.fallBack()} />
				{:else}
					<Breadboard bind:this={schematic} />
				{/if}
				<div class="views">
				<div class="flex" role="group" aria-label={t('View')}>
					{#each [{ view: 'board', label: t('Board') }, { view: 'schematic', label: t('Schematic') }] as const as choice, i (choice.view)}
						<Button
							size="sm"
							active={app.boardView === choice.view}
							aria-pressed={app.boardView === choice.view}
							onclick={() => (app.boardView = choice.view)}
							class="h-6.5 px-2 {app.boardView === choice.view ? 'z-10' : ''} {i === 0 ? 'rounded-e-none' : '-ms-px rounded-s-none'}"
						>
							{choice.label}
						</Button>
					{/each}
				</div>
				{#if app.boardView === 'board'}
					<!--
						How the board is drawn. Flat is the one that always works, so it is a choice and not a camera preset.
					-->
					<div class="flex" role="group" aria-label={t('Board drawing')}>
						{#each [{ render: '3d', label: t('3D') }, { render: 'flat', label: t('Flat') }] as const as choice, i (choice.render)}
							<Button
								size="sm"
								active={app.boardRender === choice.render}
								aria-pressed={app.boardRender === choice.render}
								disabled={choice.render === '3d' && board3d.probe === 'none'}
								title={choice.render === '3d' ? (board3d.note ?? undefined) : undefined}
								onclick={() => app.setBoardRender(choice.render)}
								class="h-6.5 px-2 {app.boardRender === choice.render ? 'z-10' : ''} {i === 0 ? 'rounded-e-none' : '-ms-px rounded-s-none'}"
							>
								{choice.label}
							</Button>
						{/each}
					</div>
					{#if shown3d && board3d.view}
						<div class="flex" role="group" aria-label={t('Camera')}>
							{#each [{ preset: 'top', label: tc('camera', 'Top'), key: '1' }, { preset: 'angle', label: tc('camera', 'Angle'), key: '2' }, { preset: 'low', label: tc('camera', 'Low'), key: '3' }, { preset: 'fit', label: tc('camera', 'Fit'), key: '0' }] as const as choice, i (choice.preset)}
								<Button
									size="sm"
									title="{choice.label} ({choice.key})"
									onclick={() => stage3d?.preset(choice.preset)}
									class="h-6.5 px-2 {i === 0 ? 'rounded-e-none' : i === 3 ? '-ms-px rounded-s-none' : '-ms-px rounded-none'}"
								>
									{choice.label}
								</Button>
							{/each}
						</div>
					{/if}
				{/if}
				</div>
			{:else}
				<Schematic bind:this={schematic} />
			{/if}
		</section>
		<aside class="right" class:open={panel === 'details'} inert={drawerClosed(narrow, panel, 'details')}>
			<Inspector />
			{@render splitter('right', 'left', t('Resize the details panel'))}
		</aside>
		{#if panel}
			<Pressable class="backdrop" aria-label={t('Close the panel')} onclick={() => (panel = null)}></Pressable>
		{/if}
	</main>

	<!--
		What a phone has no room or keys for. The panels are one tap away instead
		of always open; Rotate, Flip, Delete and Fit stand in for R, H, Del and F;
		and the scope can be put away so the drawing gets the whole screen.
	-->
	<nav class="phone-bar" aria-label={t('Phone controls')}>
		<Button size="touch" active={panel === 'parts'} onclick={() => (panel = panel === 'parts' ? null : 'parts')}>
			{t('Parts')}
		</Button>
		<Button
			size="touch"
			active={panel === 'details'}
			onclick={() => (panel = panel === 'details' ? null : 'details')}
		>
			{t('Details')}
		</Button>
		<span class="flex-1"></span>
		<Button
			size="touch"
			disabled={app.selection.length === 0 || app.locked || app.viewOnly}
			onclick={() => app.rotateSelection()}
			title={t('Rotate 90°; wires follow')}
		>
			{t('Rotate')}
		</Button>
		<Button
			size="touch"
			disabled={app.selection.length === 0 || app.locked || app.viewOnly}
			onclick={() => app.flipSelection('h')}
			title={t('Flip left to right; the circuit stays as it is')}
		>
			{t('Flip')}
		</Button>
		<Button
			size="touch"
			class="text-danger"
			disabled={app.selection.length === 0 || app.locked || app.viewOnly}
			onclick={() => app.deleteSelection()}
		>
			{t('Delete')}
		</Button>
		<span class="flex-1"></span>
		<Button size="touch" onclick={() => schematic?.fitToContent()} title={t('Fit circuit to screen')}>{t('Fit')}</Button>
		<Button
			size="touch"
			active={layout.scopeOpen}
			onclick={() => layout.toggleScope()}
			title={layout.scopeOpen ? t('Hide scope') : t('Show scope')}
		>
			{t('Scope')}
		</Button>
	</nav>

	<section class="bottom">
		{#if layout.scopeOpen}
			{@render splitter('scope', 'up', t('Resize the scope'))}
		{/if}
		<Playback />
		<div class="scope-host"><Scope /></div>
	</section>
</div>

<CommandPalette
	bind:open={finding}
	context={{ share, fitToContent: () => schematic?.fitToContent() }}
/>
<Toaster />

<style>
	.app {
		display: grid;
		/* The one column is sized by the window, not by the widest row in it. */
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: auto auto minmax(0, 1fr) auto var(--scope-height);
		height: 100vh;
		height: 100dvh;
	}

	/* Folded, the scope keeps its title bar and gives the rest to the drawing. */
	.app.scope-folded {
		grid-template-rows: auto auto minmax(0, 1fr) auto auto;
	}

	.scope-folded .scope-host {
		display: none;
	}

	/* Rows are assigned explicitly. The banner is conditional, and with automatic
	   placement its absence shifts everything below it up a row — which silently
	   collapses the scope to nothing. */
	.top {
		grid-row: 1;
		/* Or the toolbar's own width sets the column's, and the page scrolls sideways. */
		min-width: 0;
	}
	.banner {
		grid-row: 2;
	}
	main {
		grid-row: 3;
	}
	.phone-bar {
		grid-row: 4;
	}
	.bottom {
		grid-row: 5;
	}

	.banner {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		padding: 0.4rem 0.75rem;
		font-size: var(--text-2xs);
		line-height: var(--text-2xs--line-height);
		border-bottom: 1px solid var(--border);
	}

	/* The colour of what it says, as a rule down its leading edge. */
	.banner {
		box-shadow: inset 3px 0 0 var(--tone);
	}

	.banner:dir(rtl) {
		box-shadow: inset -3px 0 0 var(--tone);
	}

	.banner :global(.dismiss) {
		margin-inline-start: auto;
		border: none;
		background: none;
		color: var(--label-dim);
		font-size: 1rem;
		line-height: 1;
		cursor: pointer;
		padding: 0 0.25rem;
		border-radius: var(--radius-sm);
		transition: color var(--duration-fast) var(--ease-out-strong);
	}

	.banner :global(.dismiss:hover) {
		color: var(--text);
	}

	/* Tinted, not painted: the text stays the text colour, the tone says what kind. */
	.banner.error {
		--tone: var(--danger);
		background: color-mix(in srgb, var(--danger) 12%, var(--panel-bg));
		color: var(--text);
	}

	.banner.error strong {
		color: var(--danger);
	}

	.banner.warn {
		--tone: var(--warn);
		background: color-mix(in srgb, var(--warn) 9%, var(--panel-bg));
		color: var(--text);
	}

	main {
		display: grid;
		grid-template-columns: var(--left-width) minmax(0, 1fr) var(--right-width);
		min-height: 0;
		position: relative;
	}

	/* Phone-only, and folded away on anything wider. */
	.phone-bar,
	main :global(.backdrop) {
		display: none;
	}

	/* `overflow: hidden` is doing real work here: without it the palette's own
	   scroll container has no height to scroll within, so it grows to fit its
	   content and spills over the scope below. */
	.left,
	.right {
		background: var(--panel-bg);
		min-height: 0;
		overflow: hidden;
		/* For the splitter on its edge. */
		position: relative;
		display: grid;
		grid-template-rows: minmax(0, 1fr);
		grid-template-columns: minmax(0, 1fr);
	}

	.left {
		border-inline-end: 1px solid var(--border);
	}

	.right {
		border-inline-start: 1px solid var(--border);
	}

	.canvas {
		position: relative;
		min-width: 0;
		min-height: 0;
	}

	/* Board or schematic, over the canvas's top left corner. */
	.views {
		position: absolute;
		top: 0.5rem;
		left: 0.5rem;
		right: 0.5rem;
		display: flex;
		flex-wrap: wrap;
		gap: 0.375rem;
		z-index: 1;
		/* Only the buttons take a press: the canvas beside them still does. */
		pointer-events: none;
	}

	/* Each group on the canvas's own colour: a white board can lie under them in 3D. */
	.views > :global(*) {
		pointer-events: auto;
		border-radius: var(--radius-sm);
		background: var(--canvas-bg);
	}

	/* Focused by the skip link only, as a place to continue tabbing from. */
	.canvas:focus {
		outline: none;
	}

	/* Flex rather than fixed grid rows: the transport bar is conditional, and with
	   `grid-template-rows` its absence would hand the scope an auto-sized row and
	   collapse it to nothing. */
	.bottom {
		border-top: 1px solid var(--border);
		min-height: 0;
		display: flex;
		flex-direction: column;
		position: relative;
		/* The transport bar scrolls sideways on a phone, but its buttons still
		   pushed the page wider than the screen without this. */
		overflow: hidden;
	}

	.scope-host {
		flex: 1;
		min-height: 0;
	}

	/*
		A phone, or a tablet held upright. The drawing takes the whole width; the
		palette and inspector become drawers over it; the keys that have no key
		become a row of buttons; and the header scrolls sideways rather than
		wrapping into a wall of controls.
	*/
	@media (max-width: 900px) {
		.app {
			grid-template-rows: auto auto minmax(0, 1fr) auto auto;
		}

		main {
			grid-template-columns: minmax(0, 1fr);
			/* The drawers wait just outside; the page must not scroll to them. */
			overflow: hidden;
		}

		/* The whole height of the screen rather than the drawing's: on a phone
		   held sideways the drawing can be a hundred pixels tall, and a drawer
		   that size is no drawer. */
		.left,
		.right {
			position: fixed;
			top: 0;
			bottom: 0;
			width: min(300px, 85%);
			z-index: 40;
			transition: transform var(--duration-slow) var(--ease-drawer);
			box-shadow: var(--shadow-drawer);
		}

		.left {
			inset-inline-start: 0;
			transform: translateX(-100%);
		}

		.right {
			inset-inline-end: 0;
			transform: translateX(100%);
		}

		.left:dir(rtl) {
			transform: translateX(100%);
		}

		.right:dir(rtl) {
			transform: translateX(-100%);
		}

		.left.open,
		.right.open {
			transform: none;
		}

		main :global(.backdrop) {
			display: block;
			position: fixed;
			inset: 0;
			z-index: 39;
			border: none;
			padding: 0;
			background: var(--scrim);
			cursor: pointer;
		}

		.phone-bar {
			display: flex;
			align-items: center;
			gap: 0.3rem;
			padding: 0.3rem 0.5rem;
			background: var(--panel-bg);
			border-top: 1px solid var(--border);
			overflow-x: auto;
			scrollbar-width: none;
		}

		/* Never more than a third of a short screen, so the drawing keeps some. */
		.scope-host {
			flex: none;
			height: min(200px, 30dvh);
		}

		.app.scope-folded {
			grid-template-rows: auto auto minmax(0, 1fr) auto auto;
		}
	}
</style>
