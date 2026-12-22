<script lang="ts">
	/**
	 * The trigger's knobs, in the signals column under the traces they act on.
	 *
	 * Off, only the mode is shown: the scope rolls as it always has, and a
	 * column of settings for a trigger nobody turned on is a column to read
	 * past. On, the rest — source, edge, level, holdoff, position, hysteresis —
	 * with level and hysteresis on automatic until a value is typed.
	 */
	import { t, tc } from '$lib/i18n';
	import { ArrowDownRight, ArrowUpRight } from '@lucide/svelte';
	import { Button, Select, UnitField } from '$lib/ui';
	import { app } from '$lib/state.svelte';
	import { formatValue, parseValue } from '$lib/units';
	import type { TriggerMode, TriggerStatus } from '$lib/trigger';

	type Props = {
		/** The analog traces it can trigger on, by their place in the scope's list. */
		sources: Array<{ value: string; label: string }>;
		status: TriggerStatus | null;
		/** What an automatic level and hysteresis come to on the source, in volts. */
		resolved: { level: number; hysteresis: number } | null;
		/** Catch the next trigger, in single. */
		arm: () => void;
	};

	let { sources, status, resolved, arm }: Props = $props();

	const modes: Array<{ value: TriggerMode; label: string; description: string }> = $derived([
		{ value: 'off', label: t('Off'), description: t('The screen rolls') },
		{ value: 'auto', label: t('Auto'), description: t('Holds on a trigger. Rolls if there is none for one screen.') },
		{ value: 'normal', label: t('Normal'), description: t('Shows only triggered screens. Holds the last one.') },
		{ value: 'single', label: t('Single'), description: t('Stops the run on the first trigger') }
	]);

	const states: Record<TriggerStatus, string> = $derived({
		triggered: tc('trigger', "trig'd"),
		auto: tc('trigger', 'auto'),
		waiting: tc('trigger', 'waiting'),
		armed: tc('trigger', 'armed'),
		captured: tc('trigger', 'stopped')
	});

	const on = $derived(app.trigger.mode !== 'off');
</script>

<section class="mt-2 flex flex-col gap-1 border-t border-border px-1.5 pt-2" aria-label={t('Trigger')}>
	<div class="flex items-center gap-1 px-1">
		<h3 class="m-0 me-auto eyebrow">{t('Trigger')}</h3>
		{#if on && status}
			<span
				class="font-mono text-3xs {status === 'triggered' || status === 'captured' ? 'text-accent' : 'text-muted'}"
				role="status">{states[status]}</span
			>
		{/if}
	</div>
	<div class="flex flex-wrap items-center gap-1 px-1">
		<Select
			size="sm"
			items={modes}
			value={app.trigger.mode}
			onChange={(value) => app.setTrigger({ mode: value as TriggerMode })}
			aria-label={t('Trigger mode')}
		/>
		{#if on}
			<Button
				size="sm"
				class="h-6 px-1.5"
				onclick={() => app.setTrigger({ edge: app.trigger.edge === 'rising' ? 'falling' : 'rising' })}
				title={app.trigger.edge === 'rising' ? t('Rising edge: click for falling') : t('Falling edge: click for rising')}
				aria-label={app.trigger.edge === 'rising' ? t('Rising edge') : t('Falling edge')}
			>
				{#if app.trigger.edge === 'rising'}<ArrowUpRight />{:else}<ArrowDownRight />{/if}
			</Button>
			{#if app.trigger.mode === 'single'}
				<Button size="sm" class="h-6 px-1.5" onclick={arm} title={t('Wait for the next trigger. Resumes a stopped run.')}>
					{tc('button', 'arm')}
				</Button>
			{/if}
		{/if}
	</div>
	{#if on}
		{#if sources.length > 1}
			<div class="px-1">
				<Select
					size="sm"
					class="max-w-full"
					items={sources}
					value={String(Math.min(app.trigger.source, sources.length - 1))}
					onChange={(value) => app.setTrigger({ source: Number(value) })}
					aria-label={t('Trigger source')}
				/>
			</div>
		{/if}
		<div class="grid grid-cols-1 gap-1 px-1 pb-1">
			<UnitField
				prefix={tc('trigger', 'level')}
				unit="V"
				width="100%"
				value={app.trigger.level === null
					? `auto ${resolved ? formatValue(resolved.level, 3) : ''}`.trim()
					: formatValue(app.trigger.level, 4)}
				commit={(text) => {
					if (/^\s*(auto)?\s*$/i.test(text)) return app.setTrigger({ level: null });
					const parsed = parseValue(text);
					if (parsed !== null) app.setTrigger({ level: parsed });
				}}
				title={t('Empty or auto: midpoint of the source swing')}
				aria-label={t('Trigger level')}
			/>
			<UnitField
				prefix={tc('trigger', 'hyst')}
				unit="V"
				width="100%"
				value={app.trigger.hysteresis === null
					? `auto ${resolved ? formatValue(resolved.hysteresis, 3) : ''}`.trim()
					: formatValue(app.trigger.hysteresis, 3)}
				commit={(text) => {
					if (/^\s*(auto)?\s*$/i.test(text)) return app.setTrigger({ hysteresis: null });
					const parsed = parseValue(text);
					if (parsed !== null && parsed >= 0) app.setTrigger({ hysteresis: parsed });
				}}
				title={t('Noise smaller than this does not trigger. Empty or auto: 2% of the swing.')}
				aria-label={t('Trigger hysteresis')}
			/>
			<UnitField
				prefix={tc('trigger', 'holdoff')}
				unit="s"
				width="100%"
				value={formatValue(app.trigger.holdoff, 3)}
				commit={(text) => {
					const parsed = parseValue(text);
					if (parsed !== null && parsed >= 0) app.setTrigger({ holdoff: parsed });
				}}
				title={t('Time to ignore the source after a trigger. Set it longer than a burst to trigger on its first pulse.')}
				aria-label={t('Trigger holdoff')}
			/>
			<UnitField
				prefix={tc('trigger', 'pre')}
				unit="%"
				width="100%"
				value={String(Math.round(app.trigger.position * 100))}
				commit={(text) => {
					const parsed = Number(text);
					if (text.trim() !== '' && Number.isFinite(parsed)) app.setTrigger({ position: parsed / 100 });
				}}
				title={t('Part of the screen before the trigger')}
				aria-label={t('Pre-trigger, percent of screen')}
			/>
		</div>
	{/if}
</section>
