<script lang="ts">
	import { CodeXml, Eraser, FileDown, FileImage, FolderOpen, Grid3x3, ListOrdered, Redo2, Share2, Undo2, Workflow } from '@lucide/svelte';
	import { t } from '$lib/i18n';
	import { Button, Menu, MenuItem, MenuSeparator, Select, ToolbarSeparator } from '$lib/ui';
	import { SYMBOL_STANDARDS } from '$lib/schematic/symbols';
	import {
		clearAndReport,
		copyEmbedAndReport,
		copyStepsAndReport,
		newBreadboardAndReport,
		openAsSchematicAndReport,
		openFromFile,
		saveSvgToFile,
		saveToFile,
		shareAndReport
	} from '$lib/document';
	import { app } from '$lib/state.svelte';
	import LanguageMenu from './LanguageMenu.svelte';

	type Props = {
		/**
		 * Put the circuit in a link and resolve to it. The page does this rather
		 * than the toolbar, because the draft that is being autosaved has to
		 * learn that it now continues the link.
		 */
		share: () => Promise<string>;
	};

	let { share }: Props = $props();

	const empty = $derived(app.schematic.instances.length === 0 && app.schematic.wires.length === 0);
</script>

<Button
	variant="ghost"
	size="icon"
	disabled={!app.canUndo}
	onclick={() => app.undo()}
	title={t('Undo (Ctrl+Z)')}
	aria-label={t('Undo')}
>
	<Undo2 />
</Button>
<Button
	variant="ghost"
	size="icon"
	disabled={!app.canRedo}
	onclick={() => app.redo()}
	title={t('Redo (Ctrl+Shift+Z)')}
	aria-label={t('Redo')}
>
	<Redo2 />
</Button>
<!-- No confirmation: it is one undo away, and the toast says so. -->
<Button
	variant="ghost"
	size="icon"
	disabled={empty}
	onclick={() => clearAndReport(app)}
	title={t('Clear circuit')}
	aria-label={t('Clear circuit')}
>
	<Eraser />
</Button>

<ToolbarSeparator />

<!--
	How the symbols are drawn, which is the reader's habit rather than a
	property of the circuit: not shared, not saved with the drawing.
-->
<Select
	items={SYMBOL_STANDARDS}
	value={app.symbolStandard}
	onChange={(value) => app.setSymbolStandard(value)}
	aria-label={t('Symbol standard')}
/>

<LanguageMenu />

<Menu label={t('File')}>
	<MenuItem onAction={() => newBreadboardAndReport(app)} disabled={app.locked}><Grid3x3 /> {t('New breadboard')}</MenuItem>
	{#if app.onBoard}
		<MenuItem onAction={() => openAsSchematicAndReport(app)} disabled={app.locked}><Workflow /> {t('Open as schematic')}</MenuItem>
	{/if}
	<MenuSeparator />
	<MenuItem onAction={() => saveToFile(app)} shortcut="Ctrl+S"><FileDown /> {t('Save to file')}</MenuItem>
	<MenuItem onAction={() => openFromFile(app)} shortcut="Ctrl+O"><FolderOpen /> {t('Open file…')}</MenuItem>
	<MenuItem
		onAction={() => saveSvgToFile(app)}
		disabled={app.breadboard !== null}
		title={app.breadboard !== null
			? t('A breadboard has no schematic. Open it as a schematic first.')
			: t('Save the drawing as an SVG file, readable as text')}
	>
		<FileImage /> {t('Export as SVG')}
	</MenuItem>
	<MenuSeparator />
	<MenuItem
		onAction={() => copyStepsAndReport(app)}
		title={t('Copy the edit steps as text, for replay')}
	>
		<ListOrdered /> {t('Copy edit steps')}
	</MenuItem>
</Menu>

<Button onclick={() => shareAndReport(app, share)} title={t('Copy a link that contains the circuit')}>
	<Share2 /> {t('Share')}
</Button>
<Button
	variant="ghost"
	size="icon"
	disabled={empty}
	onclick={() => copyEmbedAndReport(app)}
	title={t('Copy embed code: this circuit, live, in a web page')}
	aria-label={t('Copy embed code')}
>
	<CodeXml />
</Button>
