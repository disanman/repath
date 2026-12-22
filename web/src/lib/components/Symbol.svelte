<script lang="ts">
	/**
	 * SVG rendering of a component symbol, for the palette.
	 *
	 * The geometry itself lives in `schematic/symbols.ts` so the canvas editor
	 * draws exactly the same shapes. Keeping two copies in sync by hand is how
	 * symbols end up subtly different between the palette and the schematic. The
	 * few parts too dense for an icon carry a second drawing beside the first.
	 */
	import { shapeToPathData, symbolIcon } from '$lib/schematic/symbols';
	import { app } from '$lib/state.svelte';

	interface Props {
		kind: string;
		params?: Record<string, number | string>;
	}

	let { kind, params = {} }: Props = $props();

	// Read the standard so the palette redraws when it changes; the geometry
	// itself takes it from the module, like the canvas does.
	const icon = $derived.by(() => {
		void app.symbolStandard;
		return symbolIcon(kind, params);
	});
</script>

{#each icon.shapes as shape, i (i)}
	<path d={shapeToPathData(shape)} class:filled={shape.fill} />
{/each}

{#each icon.labels as label, i (i)}
	<text
		x={label.x}
		y={label.y}
		class="pin-label"
		text-anchor={label.anchor ?? 'middle'}
		font-size={label.size ?? 11}>{label.text}</text
	>
{/each}

<style>
	path {
		stroke: var(--symbol-stroke, var(--symbol));
		stroke-width: 1.25;
		stroke-linecap: round;
		stroke-linejoin: round;
		fill: none;
		vector-effect: non-scaling-stroke;
	}

	.filled {
		fill: var(--symbol-stroke, var(--symbol));
	}

	.pin-label {
		font-family: inherit;
		fill: var(--symbol-stroke, var(--symbol));
		stroke: none;
		/* The middle the canvas sets a label by, so a mark sits the same in both. */
		dominant-baseline: central;
	}
</style>
