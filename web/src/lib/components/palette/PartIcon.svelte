<script lang="ts">
	import { iconFrame } from '$lib/schematic/symbols';
	import { app } from '$lib/state.svelte';
	import Symbol from '../Symbol.svelte';

	type Props = { kind: string; class?: string };

	let { kind, class: className = '' }: Props = $props();

	const frame = $derived.by(() => {
		void app.symbolStandard;
		return iconFrame(kind);
	});
</script>

<svg
	viewBox="{frame.x} {frame.y} {frame.w} {frame.h}"
	class="shrink-0 {className}"
	aria-hidden="true"
>
	<Symbol {kind} />
</svg>
