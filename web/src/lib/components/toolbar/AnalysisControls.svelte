<script lang="ts">
	import { say, t, tc, tn } from '$lib/i18n';
	import { Button, Select, UnitField } from '$lib/ui';
	import { definitionFor } from '$lib/schematic/model';
	import { LOGIC_FAMILIES } from '$lib/schematic/logic';
	import { app } from '$lib/state.svelte';
	import { formatValue, parseValue } from '$lib/units';
	import type { Analysis } from '$lib/format';

	const analyses = $derived([
		{ value: 'transient', label: t('Transient') },
		{ value: 'frequency', label: t('Frequency') },
		{ value: 'dc', label: t('DC sweep') }
	]);

	/** The sources the sweep can turn, for the picker. */
	const sourceItems = $derived(app.dcSources.map((s) => ({ value: s.name, label: s.name })));
	const sweptUnit = $derived(app.dcSwept?.unit ?? 'V');

	/** Whether anything on the drawing has a digital pin to speak of. */
	const hasDigital = $derived(
		app.schematic.instances.some((instance) =>
			definitionFor(instance).pins.some((pin) => pin.domain === 'digital')
		)
	);

	/** A positive value in engineering notation, or null for anything else. */
	function positive(text: string): number | null {
		const parsed = parseValue(text);
		return parsed !== null && parsed > 0 ? parsed : null;
	}
</script>

<Select
	items={analyses}
	value={app.analysis}
	onChange={(value) => app.setAnalysis(value as Analysis)}
	aria-label={t('Analysis')}
/>

{#if app.analysis === 'frequency'}
	<UnitField
		prefix={tc('range', 'from')}
		unit="Hz"
		value={formatValue(app.acStart, 3)}
		commit={(text) => {
			const parsed = positive(text);
			if (parsed !== null) app.acStart = parsed;
		}}
		aria-label={t('Sweep start frequency')}
	/>
	<UnitField
		prefix={tc('range', 'to')}
		unit="Hz"
		value={formatValue(app.acStop, 3)}
		commit={(text) => {
			const parsed = positive(text);
			if (parsed !== null) app.acStop = parsed;
		}}
		aria-label={t('Sweep stop frequency')}
	/>
{:else if app.analysis === 'dc'}
	<!--
		Only a choice when there is one: a drawing with a single source sweeps
		that, and a picker with one entry in it is a label pretending otherwise.
	-->
	{#if sourceItems.length > 1}
		<Select
			items={sourceItems}
			value={app.dcSwept?.name ?? ''}
			onChange={(value) => (app.dcSource = value)}
			aria-label={t('Source to sweep')}
		/>
	{:else}
		<span class="shrink-0 font-mono text-2xs text-muted" title={t('Swept source')}>
			{app.dcSwept?.name ?? t('no source')}
		</span>
	{/if}
	<UnitField
		prefix={tc('range', 'from')}
		unit={sweptUnit}
		width="3.5rem"
		value={formatValue(app.dcStart, 4)}
		commit={(text) => {
			const parsed = parseValue(text);
			if (parsed !== null) app.dcStart = parsed;
		}}
		aria-label={t('Sweep start value')}
	/>
	<UnitField
		prefix={tc('range', 'to')}
		unit={sweptUnit}
		width="3.5rem"
		value={formatValue(app.dcStop, 4)}
		commit={(text) => {
			const parsed = parseValue(text);
			if (parsed !== null) app.dcStop = parsed;
		}}
		aria-label={t('Sweep stop value')}
	/>
	<UnitField
		prefix={tc('range', 'step')}
		unit={sweptUnit}
		width="3.5rem"
		value={formatValue(app.dcStep, 4)}
		commit={(text) => {
			const parsed = parseValue(text);
			if (parsed !== null) app.dcStep = parsed;
		}}
		aria-label={t('Sweep step')}
	/>
	<!-- How many points that is, or what is wrong with it, before Run is pressed. -->
	{#if 'error' in app.dcPlan}
		<span class="shrink-0 text-2xs text-danger" title={say(app.dcPlan.error)} role="status">
			{t('invalid')}
		</span>
	{:else}
		<span class="shrink-0 font-mono text-2xs text-muted" title={t('Points in the sweep')}>
			{tn(app.dcPlan.values.length, '{count} pt', '{count} pts')}
		</span>
	{/if}
{:else}
	<!--
		The timebase: how much simulated time the screen covers. Not a length
		any more — the run does not have one — but the width of the window it
		is watched through, and what Single captures one of.
	-->
	<UnitField
		prefix={tc('time', 'window')}
		unit="s"
		title={t('Simulated time across the screen')}
		value={formatValue(app.stopTime, 3)}
		commit={(text) => {
			const parsed = positive(text);
			if (parsed !== null) app.setStopTime(parsed);
		}}
		aria-label={t('Timebase')}
	/>
{/if}

<!--
	One temperature for the drawing, because that is the question people
	ask of a circuit: does it still work in a cold car, or inside a hot
	enclosure. Every junction drop, every gain and every resistor moves
	with it.
-->
<UnitField
	prefix={tc('temperature', 'at')}
	unit="°C"
	width="2.5rem"
	value={String(app.temperature)}
	commit={(text) => {
		const parsed = Number(text);
		if (text.trim() !== '' && Number.isFinite(parsed)) app.setTemperature(parsed);
	}}
	aria-label={t('Circuit temperature')}
/>

<!--
	Only where it means something. On a purely analog drawing the family
	decides nothing, and a control that changes nothing is worse than no
	control: it invites the reader to believe it matters here.
-->
{#if hasDigital}
	<Select
		items={LOGIC_FAMILIES}
		value={app.logicFamily}
		onChange={(value) => app.setLogicFamily(value)}
		aria-label={t('Logic family')}
		title={t('Logic voltage levels')}
	/>
{/if}

<!--
	One sample says nothing; half a dozen say whether the corner of a
	filter is a property of the design or of the parts that happened to be
	in the drawer. So the button rerolls rather than toggling.
-->
<Button
	active={app.sample > 0}
	class="tabular-nums"
	onclick={() => app.setSample(app.sample > 0 ? app.sample + 1 : 1)}
	oncontextmenu={(e) => {
		e.preventDefault();
		app.setSample(0);
	}}
	title={app.sample > 0
		? t('Sample #{number}. Click: new sample. Right-click: nominal values.', { number: app.sample })
		: t('Use random part values within each tolerance')}
>
	{app.sample > 0 ? t('sample #{number}', { number: app.sample }) : tc('part values', 'nominal')}
</Button>

<!--
	One sample answers "does it work with these parts". This answers the
	question anyone actually has: does it work with the parts I am going
	to be sent.
-->
<Button
	active={app.sweepCount > 0}
	class="tabular-nums"
	onclick={() => app.setSweep(app.sweepCount > 0 ? 0 : 25)}
	title={app.sweepCount > 0
		? tn(app.sweepCount, '{count} sample. The band shows its spread.', '{count} samples. The band shows their spread.')
		: t('Run 25 samples and shade their spread')}
>
	{app.sweepCount > 0 ? `×${app.sweepCount}` : tc('button', 'sweep')}
</Button>
