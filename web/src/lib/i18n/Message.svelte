<script lang="ts" module>
	import type { Snippet } from 'svelte';
	import type { Names } from './index';

	/** A snippet for each hole that holds markup, and a value for the rest. */
	type Holes<M extends string> = { [Name in Names<M>]: Snippet | string | number };
</script>

<script lang="ts" generics="const M extends string">
	import { pieces } from './index';

	/**
	 * A sentence with markup inside it, translated whole: the order of its
	 * holes is the language's, not ours.
	 *
	 *     <Message text="Press {key} to undo">{#snippet key()}<kbd>Z</kbd>{/snippet}</Message>
	 */
	let { text, ...holes }: { text: M } & Holes<M> = $props();
	const given = $derived(holes as unknown as Record<string, Snippet | string | number>);
</script>

{#each pieces(text) as piece, i (i)}{#if 'text' in piece}{piece.text}{:else}{@const hole = given[piece.name]}{#if typeof hole === 'function'}{@render hole()}{:else}<bdi>{hole}</bdi>{/if}{/if}{/each}
