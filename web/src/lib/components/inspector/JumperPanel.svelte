<script lang="ts">
	import { Trash2 } from '@lucide/svelte';
	import { t, tr } from '$lib/i18n';
	import { Button, Pressable } from '$lib/ui';
	import { JUMPER_INK } from '$lib/breadboard/draw';
	import { socketPrint } from '$lib/breadboard/footprints';
	import type { Jumper, LegEnd } from '$lib/breadboard/lower';
	import { JUMPER_COLOURS } from '$lib/breadboard/stored';
	import { app } from '$lib/state.svelte';
	import { fieldLabel, sectionTitle } from './styles';

	/**
	 * A jumper: where its ends are, and its colour. The colour is the
	 * builder's own information, red for + and black for 0 V, and the next
	 * jumper drawn takes the one chosen here.
	 */
	let { jumper }: { jumper: Jumper } = $props();

	/** An end as it is printed: a hole by its name, a socket by its part and print. */
	function shown(end: LegEnd): string {
		if (!('on' in end)) return t('not plugged in');
		const holder = app.schematic.instances.find((i) => i.id === end.on);
		return holder ? `${holder.name} ${socketPrint(holder, end.hole)}` : end.hole;
	}
</script>

<section class="flex flex-col gap-2">
	<h3 class={sectionTitle}>{t('Jumper')}</h3>
	<p class="m-0 font-mono text-ui text-fg" data-testid="jumper-ends">{shown(jumper.from)} – {shown(jumper.to)}</p>
	<div class="flex flex-col gap-1">
		<span class={fieldLabel} id="jumper-colour">{t('Colour')}</span>
		<div class="flex flex-wrap gap-1" role="radiogroup" aria-labelledby="jumper-colour">
			{#each JUMPER_COLOURS as colour (colour)}
				<Pressable
					role="radio"
					aria-checked={jumper.colour === colour}
					aria-label={tr(colour)}
					title={tr(colour)}
					disabled={app.locked}
					class="size-6 cursor-pointer rounded-full border border-border p-0 outline-offset-1 aria-checked:outline-2 aria-checked:outline-accent disabled:cursor-default disabled:opacity-50"
					style="background: {JUMPER_INK[colour]}"
					onclick={() => app.setJumperColour(jumper.id, colour)}
				/>
			{/each}
		</div>
	</div>
	<Button class="text-danger" disabled={app.locked || app.viewOnly} onclick={() => app.deleteSelection()}>
		<Trash2 /> {t('Delete')} <kbd class="font-mono text-3xs text-muted">{t('Del')}</kbd>
	</Button>
</section>
