<script lang="ts">
	import { Boxes, Group, Ungroup } from '@lucide/svelte';
	import { t, tc, tn } from '$lib/i18n';
	import { Button } from '$lib/ui';
	import { app } from '$lib/state.svelte';
	import CircuitIssues from './CircuitIssues.svelte';
	import JumperPanel from './JumperPanel.svelte';
	import NameField from './NameField.svelte';
	import PartPanel from './PartPanel.svelte';
	import { hint, sectionTitle } from './styles';

	/**
	 * The right-hand panel: whatever is selected, and what is wrong with the
	 * circuit whatever is selected.
	 *
	 * Each kind of selection has its own panel, so this file only decides which.
	 */
	const instance = $derived(app.selectedInstances.length === 1 ? app.selectedInstances[0] : null);
	const count = $derived(app.selectedInstances.length);
	const parts = $derived(app.schematic.instances.filter((i) => i.kind !== 'port').length);
	const wires = $derived(app.schematic.wires.length);
	const jumpers = $derived(app.onBoard ? (app.breadboard?.jumpers.length ?? 0) : 0);

	const kbd = 'rounded border border-border px-1 font-mono text-3xs text-strong';
</script>

<div class="flex h-full min-h-0 w-full min-w-0 flex-col gap-3 overflow-y-auto p-3">
	{#if app.selectedGroup && !instance}
		<!--
			A group is a name over its parts, and the name is the one thing about it
			to edit here. Everything else — moving, turning, removing — is done to
			the parts, which are what is selected.
		-->
		<NameField
			label={t('Group')}
			value={app.selectedGroup.name}
			commit={(raw) => (app.selectedGroup ? app.renameGroup(app.selectedGroup.id, raw) : null)}
			disabled={app.locked}
			aria-label={t('Group name')}
		/>
		<p class={hint}>
			{tn(
				app.selectedGroup.members.length,
				'{count} part. Drag the name to move the group. Drag a part out of the frame to remove it from the group.',
				'{count} parts. Drag the name to move the group. Drag a part out of the frame to remove it from the group.'
			)}
		</p>
		<div class="flex gap-1.5">
			<Button class="flex-1" disabled={app.locked} onclick={() => app.ungroupSelection()}>
				<Ungroup /> {t('Ungroup')} <kbd class="font-mono text-3xs text-muted">U</kbd>
			</Button>
			<Button class="flex-1" disabled={app.locked} onclick={() => app.boxSelection()}>
				<Boxes /> {t('Box up')} <kbd class="font-mono text-3xs text-muted">B</kbd>
			</Button>
		</div>
	{:else if app.selectedJumper}
		<JumperPanel jumper={app.selectedJumper} />
	{:else if instance}
		{#key instance.id}
			<PartPanel {instance} />
		{/key}
	{:else if count > 1}
		<h3 class={sectionTitle}>{tn(count, '{count} part selected', '{count} parts selected')}</h3>
		<div class="flex gap-1.5">
			<Button class="flex-1" disabled={app.locked} onclick={() => app.groupSelection()}>
				<Group /> {tc('button', 'Group')} <kbd class="font-mono text-3xs text-muted">G</kbd>
			</Button>
			<Button class="flex-1" disabled={app.locked} onclick={() => app.boxSelection()}>
				<Boxes /> {t('Box up')} <kbd class="font-mono text-3xs text-muted">B</kbd>
			</Button>
		</div>
		<!-- Keys are no help on a touch screen; the phone bar has Rotate and Delete. -->
		<p class="{hint} [@media(pointer:coarse)]:hidden">
			<kbd class={kbd}>R</kbd> {tc('key', 'rotate')} · <kbd class={kbd}>H</kbd> {tc('key', 'flip')} · <kbd class={kbd}>{t('Del')}</kbd>
			{tc('key', 'delete')} · <kbd class={kbd}>{t('Ctrl')}</kbd>+<kbd class={kbd}>D</kbd> {tc('key', 'duplicate')}
		</p>
	{:else}
		<!--
			Nothing selected is the state the app opens in, so it says what the
			drawing holds and how to get going, rather than only what to click.
		-->
		<section class="flex flex-col gap-2">
			<h3 class={sectionTitle}>{app.inside ? t('Inside {block}', { block: app.inside.name }) : t('This circuit')}</h3>
			<div class="grid grid-cols-2 gap-1.5">
				<div class="rounded-md border border-border bg-canvas px-2 py-1.5">
					<div class="font-mono text-base text-fg" data-testid="part-count">{parts}</div>
					<div class="text-3xs text-muted">{tn(parts, 'part', 'parts')}</div>
				</div>
				<!-- A board has no wires: its jumpers are what joins one strip to another. -->
				{#if app.onBoard}
					<div class="rounded-md border border-border bg-canvas px-2 py-1.5">
						<div class="font-mono text-base text-fg" data-testid="jumper-count">{jumpers}</div>
						<div class="text-3xs text-muted">{tn(jumpers, 'jumper', 'jumpers')}</div>
					</div>
				{:else}
					<div class="rounded-md border border-border bg-canvas px-2 py-1.5">
						<div class="font-mono text-base text-fg" data-testid="wire-count">{wires}</div>
						<div class="text-3xs text-muted">{tn(wires, 'wire', 'wires')}</div>
					</div>
				{/if}
			</div>
		</section>

		<!-- Keys are no help on a touch screen. -->
		<section class="flex flex-col gap-1.5 [@media(pointer:coarse)]:hidden">
			<h3 class={sectionTitle}>{t('Keys')}</h3>
			<ul class="m-0 flex list-none flex-col gap-1 p-0 text-3xs text-muted">
				<li><kbd class={kbd}>/</kbd> {tc('key', 'find part')}</li>
				<li><kbd class={kbd}>{t('Ctrl')}</kbd>+<kbd class={kbd}>K</kbd> {tc('key', 'find part or command')}</li>
				{#if app.onDrawing}
					<li>{t('Click a part: select · in a run: operate')}</li>
				{:else if app.onBoard && app.board3d}
					<li>{t('Drag from a hole: jumper')}</li>
					<li>{t('Drag a leg end: bend · drag a part: move')}</li>
					<li>{t('Right drag: turn · middle drag: pan · wheel: zoom')}</li>
					<li><kbd class={kbd}>R</kbd> {tc('key', 'rotate')} · <kbd class={kbd}>{t('Del')}</kbd> {tc('key', 'delete')}</li>
					<li><kbd class={kbd}>1</kbd> {tc('key', 'top')} · <kbd class={kbd}>2</kbd> {tc('key', 'angle')} · <kbd class={kbd}>3</kbd> {tc('key', 'low')} · <kbd class={kbd}>0</kbd> {tc('key', 'fit')}</li>
				{:else if app.onBoard}
					<li>{t('Drag from a hole: jumper')}</li>
					<li>{t('Drag a leg end: bend · drag a part: move')}</li>
					<li>{t('Double-click a jumper: bend')}</li>
					<li><kbd class={kbd}>R</kbd> {tc('key', 'rotate')} · <kbd class={kbd}>{t('Del')}</kbd> {tc('key', 'delete')}</li>
				{:else}
					<li>{t('Drag from a pin: draw wire')}</li>
					<li><kbd class={kbd}>R</kbd> {tc('key', 'rotate')} · <kbd class={kbd}>H</kbd> {tc('key', 'flip')} · <kbd class={kbd}>{t('Shift')}</kbd>{tc('Shift', '-click: place again')}</li>
				{/if}
				<li><kbd class={kbd}>{t('Space')}</kbd> {tc('key', 'run/pause')} · <kbd class={kbd}>F</kbd> {tc('key', 'fit to screen')}</li>
			</ul>
		</section>
	{/if}

	<CircuitIssues />
</div>
