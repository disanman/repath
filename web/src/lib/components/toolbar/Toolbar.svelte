<script lang="ts">
	import {
		CodeXml,
		Ellipsis,
		Eraser,
		FileDown,
		FolderOpen,
		Grid3x3,
		ListOrdered,
		Redo2,
		Search,
		Share2,
		Undo2,
		Workflow
	} from '@lucide/svelte';
	import { t } from '$lib/i18n';
	import { Button, Menu, MenuGroup, MenuItem, MenuSeparator, ToolbarSeparator } from '$lib/ui';
	import { overflowHint } from '$lib/ui/overflow';
	import { LANGUAGES } from '$lib/i18n/languages';
	import { SYMBOL_STANDARDS } from '$lib/schematic/symbols';
	import {
		clearAndReport,
		copyEmbedAndReport,
		copyStepsAndReport,
		newBreadboardAndReport,
		openAsSchematicAndReport,
		openFromFile,
		saveToFile,
		shareAndReport
	} from '$lib/document';
	import { app } from '$lib/state.svelte';
	import AnalysisControls from './AnalysisControls.svelte';
	import DocumentControls from './DocumentControls.svelte';
	import LanguageItems from './LanguageItems.svelte';

	type Props = {
		share: () => Promise<string>;
		/** Open the command palette. */
		onFind: () => void;
	};

	let { share, onFind }: Props = $props();
</script>

<!--
	Two halves: what the simulation is set up to do on the left, and what
	happens to the document on the right. Run itself is under the drawing, with
	the rest of the transport.

	On a narrow screen the simulation settings scroll sideways, faded at the
	edge that has more, and the document's controls fold into one menu that
	never scrolls away. Scrolling the whole row hid File and Share off the right
	edge at 768 px, with nothing to say they were there.
-->
<header
	class="flex items-center gap-4 border-b border-border bg-panel px-3 py-1.5 narrow:gap-2 narrow:px-2.5"
>
	<!--
		The mark from brand/mark/repath-mark.svg, drawn with the small cut's
		stroke (10.5 for 7): at this size the full weight thins to a hairline.
		Sized and set as in the logo: 1.16 times as tall as the h, standing on
		the baseline, which the box's margin under the stroke would lift. Its
		two colours are the brand's fixed Signal blue and Settled green for dark
		grounds, not theme tokens, so a theme change cannot recolour the logo.
	-->
	<strong class="brand flex shrink-0 items-baseline text-md font-semibold tracking-[-0.035em]">
		<svg class="size-[0.95em] translate-y-[0.065em]" viewBox="24 16 96 96" aria-hidden="true">
			<defs>
				<linearGradient id="toolbar-signal" x1="40" x2="104" gradientUnits="userSpaceOnUse">
					<stop offset=".25" stop-color="#4ea8ff" />
					<stop offset="1" stop-color="#7fe3a0" />
				</linearGradient>
			</defs>
			<path
				d="M36 102V66c0-26 6-40 14-40s9 30 17 30 8-18 15-18 7 9 14 9 5-4 12-4"
				fill="none"
				stroke="url(#toolbar-signal)"
				stroke-width="10.5"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
		repath
	</strong>

	<div
		use:overflowHint
		class="scroll-row relative flex min-w-0 flex-1 items-center gap-1.5 narrow:p-0.5"
	>
		<AnalysisControls />

		<span class="flex-1"></span>
		<!-- Where everything else is: every part, every command, by name. -->
		<Button
			class="w-52 justify-start font-normal text-muted max-[1200px]:w-auto narrow:hidden"
			onclick={onFind}
			title={t('Find part or command (Ctrl+K)')}
		>
			<Search />
			<span class="max-[1200px]:hidden">{t('Find…')}</span>
			<kbd class="ms-auto font-mono text-3xs max-[1200px]:hidden">Ctrl K</kbd>
		</Button>
		<span class="contents narrow:hidden"><ToolbarSeparator /></span>

		<div class="contents narrow:hidden">
			<DocumentControls {share} />
		</div>
	</div>

	<div class="hidden shrink-0 items-center gap-1 narrow:flex">
		<Button variant="ghost" size="icon" onclick={onFind} title={t('Find part or command')} aria-label={t('Find part or command')}>
			<Search />
		</Button>
		{#snippet more()}<Ellipsis />{/snippet}
		<Menu label={more} bare size="icon" variant="ghost" aria-label={t('File, share and edit')} title={t('File, share and edit')}>
			<MenuItem onAction={() => shareAndReport(app, share)}><Share2 /> {t('Copy link')}</MenuItem>
			<MenuItem onAction={() => copyEmbedAndReport(app)}><CodeXml /> {t('Copy embed code')}</MenuItem>
			<MenuItem onAction={() => newBreadboardAndReport(app)} disabled={app.locked}><Grid3x3 /> {t('New breadboard')}</MenuItem>
			{#if app.onBoard}
				<MenuItem onAction={() => openAsSchematicAndReport(app)} disabled={app.locked}><Workflow /> {t('Open as schematic')}</MenuItem>
			{/if}
			<MenuItem onAction={() => saveToFile(app)}><FileDown /> {t('Save to file')}</MenuItem>
			<MenuItem onAction={() => openFromFile(app)}><FolderOpen /> {t('Open file…')}</MenuItem>
			<MenuItem onAction={() => copyStepsAndReport(app)}><ListOrdered /> {t('Copy edit steps')}</MenuItem>
			<MenuSeparator />
			<MenuItem onAction={() => app.undo()}><Undo2 /> {t('Undo')}</MenuItem>
			<MenuItem onAction={() => app.redo()}><Redo2 /> {t('Redo')}</MenuItem>
			<MenuItem
				disabled={app.schematic.instances.length === 0 && app.schematic.wires.length === 0}
				onAction={() => clearAndReport(app)}
			>
				<Eraser /> {t('Clear circuit')}
			</MenuItem>
			<MenuSeparator />
			<MenuGroup label={t('Symbols')}>
				{#each SYMBOL_STANDARDS as standard (standard.value)}
					<MenuItem onAction={() => app.setSymbolStandard(standard.value)}>
						<span class="w-3 text-accent">{app.symbolStandard === standard.value ? '✓' : ''}</span>
						{standard.label}
					</MenuItem>
				{/each}
			</MenuGroup>
			{#if LANGUAGES.length > 1}
				<MenuSeparator />
				<LanguageItems />
			{/if}
		</Menu>
	</div>
</header>
