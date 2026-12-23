<script lang="ts" module>
	// By chip, so the "changed since the last compile" note survives selecting another part and back.
	// The program is kept with the sketch: Undo, Clear or Load .hex can replace it afterwards.
	const compiledSketches = new Map<string, { sketch: string; firmware: string; elf?: Uint8Array }>();

	const blink = `// Blink: turns the LED on pin 13 on and off every second.

void setup() {
  pinMode(13, OUTPUT);     // runs once at start
}

void loop() {
  digitalWrite(13, HIGH);  // LED on
  delay(1000);
  digitalWrite(13, LOW);   // LED off
  delay(1000);
}`;
</script>

<script lang="ts">
	import { Bug } from '@lucide/svelte';
	import { onMount, tick } from 'svelte';
	import { compilerLoaded, compilerSupported, compileSketch, TOOLCHAIN_RELEASE_URL } from '$lib/arduino/compile';
	import { say, t } from '$lib/i18n';
	import { Button, TextArea } from '$lib/ui';
	import { DEFAULT_CLOCK, FLASH_BYTES } from '$lib/schematic/chips-mcu';
	import { readFirmware } from '$lib/schematic/firmware';
	import type { Instance } from '$lib/schematic/model';
	import { app } from '$lib/state.svelte';
	import { hint, problem, sectionTitle } from './styles';

	let { instance }: { instance: Instance } = $props();
	const saved = $derived(String(instance.params.sketch ?? ''));
	const firmware = $derived(String(instance.params.firmware ?? ''));
	let draft = $state<string | null>(null);
	// An empty sketch starts as the Blink example: real text to edit, not a hint. Not when
	// the chip already has a program, though (an example's, or a loaded .hex): Blink would
	// pass for that program's source, and compiling it would replace the program.
	const sketch = $derived(draft ?? (saved || (firmware.trim() ? '' : blink)));
	const clock = $derived(Number(instance.params.frequency ?? DEFAULT_CLOCK));

	let available = $state<boolean | null>(null);
	let compiling = $state(false);
	/** While compiling: whether this Compile is still downloading the compiler. */
	let downloading = $state(false);
	let loaded = $state(compilerLoaded());
	let result = $state<{ error: boolean; text: string; diagnostics?: string } | null>(null);
	let lastCompiled = $state.raw<{ sketch: string; firmware: string; elf?: Uint8Array } | undefined>();
	/** HEX text as it compares: objcopy ends lines with CRLF, a pasted copy may not. */
	const sameHex = (hex: string) => hex.replace(/\r\n?/g, '\n').trim();
	let active: AbortController | undefined;

	onMount(() => {
		available = compilerSupported();
	});

	$effect.pre(() => {
		const id = instance.id;
		draft = null;
		result = null;
		lastCompiled = compiledSketches.get(id);
		compiling = false;
		downloading = false;
		loaded = compilerLoaded();
		active = undefined;
		return () => {
			active?.abort();
			// Typed a moment ago and not yet saved: the chip being left still gets it.
			flushTyped();
			stepTaken = false;
		};
	});

	/**
	 * Saves what is being typed a moment after the last key, as the other inspector boxes
	 * do, so that Save, a reload or closing the tab does not lose it while the box still
	 * has focus. The box keeps its draft: an emptied box stays empty until it loses focus.
	 */
	let typing: { id: string; name: string; text: string; arrival: number } | null = null;
	let settling: ReturnType<typeof setTimeout> | undefined;
	/** Whether this stay in the box has already cost an undo step: one sketch, one step. */
	let stepTaken = false;
	function flushTyped() {
		clearTimeout(settling);
		if (!typing) return;
		const { id, name, text, arrival } = typing;
		typing = null;
		// Another circuit loaded meanwhile can hold a part with the same id and name.
		if (arrival !== app.arrivals) return;
		const chip = app.schematic.instances.find((i) => i.id === id && i.name === name);
		// A refusal (the run is locked, say) is shown when the box loses focus and tries again.
		if (chip && String(chip.params.sketch ?? '') !== text) {
			app.turn(id, 'sketch', text, !stepTaken);
			stepTaken = true;
		}
	}
	function type(text: string) {
		draft = text;
		typing = { id: instance.id, name: instance.name, text, arrival: app.arrivals };
		clearTimeout(settling);
		settling = setTimeout(flushTyped, 350);
	}

	/**
	 * Ctrl+S in the box: the window's save handler serializes the circuit at once, so what
	 * was typed in the last moment goes to the chip first. This runs before that handler does.
	 */
	function saveShortcut(event: KeyboardEvent) {
		if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') flushTyped();
	}

	/** Leaving the box saves what was typed; Compile also saves the starting example. */
	function saveSketch(typed = true) {
		flushTyped();
		stepTaken = false;
		// The box can lose focus as it is taken down, with its chip already gone.
		if (!instance) return true;
		if (typed && draft === null) return true;
		if (sketch !== saved) {
			const refusal = app.setParam(instance.id, 'sketch', sketch);
			if (refusal) {
				result = { error: true, text: refusal };
				return false;
			}
		}
		draft = null;
		return true;
	}

	// The box's height while it is dragged taller or shorter. Kept here only: it is
	// a way of looking at the sketch, not part of the drawing, so it is neither saved
	// nor an Undo step.
	let box: HTMLTextAreaElement | null = $state(null);
	let section: HTMLElement | null = $state(null);
	let height = $state<number | null>(null);
	let drag: { at: number; height: number } | null = $state(null);

	function limits() {
		const style = getComputedStyle(box!);
		return { min: parseFloat(style.minHeight), max: parseFloat(style.maxHeight) };
	}
	function resize(to: number) {
		if (!box) return;
		const { min, max } = limits();
		height = Math.round(Math.min(max, Math.max(min, to)));
	}
	function grab(event: PointerEvent) {
		if (event.button !== 0 || !box) return;
		event.preventDefault();
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		drag = { at: event.clientY, height: box.offsetHeight };
	}
	function pull(event: PointerEvent) {
		if (drag) resize(drag.height + event.clientY - drag.at);
	}
	function release(event: PointerEvent) {
		if (!drag) return;
		(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
		drag = null;
	}
	function nudge(event: KeyboardEvent) {
		if (!box) return;
		const step = event.shiftKey ? 48 : 16;
		const { min, max } = limits();
		if (event.key === 'ArrowDown') resize(box.offsetHeight + step);
		else if (event.key === 'ArrowUp') resize(box.offsetHeight - step);
		else if (event.key === 'Home') resize(min);
		else if (event.key === 'End') resize(max);
		else return;
		event.preventDefault();
		// The window's handler would move the selected chip with the same arrows.
		event.stopPropagation();
	}

	// The debugger comes with the first use of it. It works on the program as compiled
	// here: nothing else says which line an instruction is from.
	const debuggable = $derived(lastCompiled?.elf !== undefined && sameHex(firmware) === sameHex(lastCompiled.firmware));
	let loadedDebugger = $state.raw<typeof import('./McuDebug.svelte') | null>(null);
	let opening = $state(false);
	const debugging = $derived(debuggable && (loadedDebugger?.isOpen(instance.id) ?? false));
	$effect.pre(() => {
		// One opened before, on this chip or another, is there when the panel comes back.
		if (app.debugger && !loadedDebugger) void loadDebugger();
	});
	async function loadDebugger() {
		loadedDebugger = await import('./McuDebug.svelte');
		return loadedDebugger;
	}
	async function debug() {
		if (!lastCompiled?.elf || opening) return;
		opening = true;
		const { sketch, firmware, elf } = lastCompiled;
		const id = instance.id;
		try {
			(await loadDebugger()).open(id, { sketch, firmware, elf });
			// The button pressed has gone: its keys are for a focus in the panel.
			await tick();
			section?.querySelector<HTMLElement>('[data-debugger] button')?.focus();
		} catch (cause) {
			result = {
				error: true,
				text: t('The debugger could not start: {reason}', {
					reason: cause instanceof Error ? cause.message : String(cause)
				})
			};
		} finally {
			opening = false;
		}
	}

	async function edit() {
		loadedDebugger?.close(instance.id);
		await tick();
		box?.focus();
	}

	async function compile() {
		if (!available || compiling || app.locked || !sketch.trim()) return;
		const source = sketch;
		const targetClock = clock;
		if (!saveSketch(false)) return;

		const target = instance;
		const id = target.id;
		const before = target.params.firmware;
		const controller = new AbortController();
		active = controller;
		compiling = true;
		downloading = false;
		result = null;
		const start = performance.now();
		const stillSelected = () =>
			!controller.signal.aborted && instance === target &&
			app.selectedInstances.length === 1 && app.selectedInstances[0] === target;

		try {
			const body = await compileSketch(
				source,
				(stage) => {
					if (!controller.signal.aborted) downloading = stage === 'download';
				},
				controller.signal,
				targetClock
			);
			if (!stillSelected()) return;
			const { bytes, problem: invalid } = readFirmware(body.hex, FLASH_BYTES);
			if (invalid || !bytes) throw new Error(invalid || t('The compiled program is empty.'));
			if (target.params.firmware !== before) throw new Error(t('The program changed while compiling. Compile again.'));
			if (Number(target.params.frequency ?? DEFAULT_CLOCK) !== targetClock) {
				throw new Error(t('The clock changed while compiling. Compile again.'));
			}

			const refusal = app.setParam(id, 'firmware', body.hex);
			if (refusal) throw new Error(refusal);
			lastCompiled = { sketch: source, firmware: body.hex, elf: body.elf };
			compiledSketches.set(id, lastCompiled);
			const seconds = ((performance.now() - start) / 1000).toFixed(2);
			result = {
				error: false,
				text: t('Compiled {bytes} bytes in {seconds} s.', { bytes: bytes.toLocaleString('en'), seconds }),
				diagnostics: body.diagnostics.trim() || undefined
			};
		} catch (cause) {
			if (stillSelected()) {
				result = { error: true, text: cause instanceof Error ? cause.message : String(cause) };
			}
		} finally {
			loaded = compilerLoaded();
			if (active === controller) {
				active = undefined;
				compiling = false;
				downloading = false;
			}
		}
	}
</script>

<section bind:this={section} class="flex flex-col gap-1.5">
	<div class="flex items-baseline justify-between gap-2">
		<h3 class={sectionTitle}>{t('Sketch')}</h3>
		<a
			href={TOOLCHAIN_RELEASE_URL}
			target="_blank"
			rel="noopener noreferrer"
			class="text-3xs text-muted underline-offset-2 hover:text-fg hover:underline"
			title={t('avr-toolchain-wasm v1.0.0 release and source code')}
		>
			{t('Compiler source')}
		</a>
	</div>
	{#if debugging && loadedDebugger}
		<loadedDebugger.default {instance} edited={sketch !== lastCompiled?.sketch} onedit={edit} />
	{:else}
		<div class="flex flex-col">
			<!-- 10 lines is the least that shows Blink without scrolling; 40 keeps a long sketch from
				pushing the Program section off the screen. -->
			<TextArea
				bind:element={box}
				rows={15}
				spellcheck="false"
				aria-label={t('Arduino sketch')}
				value={sketch}
				oninput={(event) => type(event.currentTarget.value)}
				onblur={() => saveSketch()}
				onkeydown={saveShortcut}
				style={height === null ? undefined : `height: ${height}px`}
				class="min-h-[10lh] max-h-[40lh] w-full resize-none rounded-t-control border border-b-0 border-border bg-canvas px-2 py-1.5 font-mono text-3xs leading-normal text-fg outline-none field"
			/>
			<!-- A focusable separator is a widget in ARIA terms, which the checker does not know. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
			<div
				role="separator"
				tabindex="0"
				aria-label={t('Resize the sketch box')}
				aria-orientation="horizontal"
				aria-valuenow={height ?? box?.offsetHeight ?? 0}
				aria-valuemin={box ? limits().min : undefined}
				aria-valuemax={box ? limits().max : undefined}
				title={t('Drag to resize; double-click to reset')}
				onpointerdown={grab}
				onpointermove={pull}
				onpointerup={release}
				onpointercancel={release}
				ondblclick={() => (height = null)}
				onkeydown={nudge}
				class="group flex h-2 w-full cursor-ns-resize touch-none items-center justify-center rounded-b-control border border-t-0 border-border bg-panel outline-none select-none hover:bg-hover focus-visible:bg-hover {drag
					? 'bg-hover'
					: ''}"
			>
				<span
					class="pointer-events-none h-0.5 w-8 rounded-full bg-muted opacity-60 group-hover:opacity-100 group-focus-visible:opacity-100 {drag
						? 'opacity-100'
						: ''}"
				></span>
			</div>
		</div>
		<div class="flex gap-1.5">
			<Button size="sm" onclick={compile} disabled={!available || compiling || app.locked || !sketch.trim()}>
				{downloading ? t('Downloading the compiler…') : compiling ? t('Compiling…') : t('Compile')}
			</Button>
			<Button
				size="sm"
				onclick={debug}
				disabled={!debuggable || compiling || opening}
				title={debuggable ? t('Stop at lines and see variables') : t('Compile the sketch to debug it')}
			>
				<Bug /> {t('Debug')}
			</Button>
		</div>
		{#if app.locked}
			<p class={hint}>{t('Stop the run to compile.')}</p>
		{/if}
		{#if !saved && draft === null && firmware.trim()}
			<p class={hint}>
				{t('This program has no sketch here: it was loaded as a .hex. Compiling a sketch replaces it.')}
			</p>
		{/if}
		{#if available === false}
			<p class={hint}>
				{t('This browser cannot run the compiler. Compile in the Arduino IDE and load the .hex below.')}
			</p>
		{:else if available && !loaded && !compiling}
			<p class={hint}>{t('The first Compile downloads the compiler, about 14 MB, into this tab.')}</p>
		{/if}
		{#if lastCompiled !== undefined && sameHex(firmware) !== sameHex(lastCompiled.firmware)}
			<p class={hint}>{t('The program is no longer the one compiled from this sketch.')}</p>
		{:else if lastCompiled !== undefined && sketch !== lastCompiled.sketch}
			<p class={hint}>{t('The sketch changed since the last compile.')}</p>
		{/if}
		{#if result?.error}
			<pre class="{problem} max-h-[10lh] overflow-auto font-mono whitespace-pre-wrap break-words" role="alert">{say(result.text)}</pre>
		{:else if result}
			<p class={hint} role="status">{result.text}</p>
			{#if result.diagnostics}
				<pre class="{hint} max-h-[10lh] overflow-auto font-mono whitespace-pre-wrap break-words">{result.diagnostics}</pre>
			{/if}
		{/if}
	{/if}
</section>
