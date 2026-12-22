<script lang="ts">
	import { chooseAndReport } from '$lib/commands/commands';
	import { t } from '$lib/i18n';
	import { LANGUAGES } from '$lib/i18n/languages';
	import { locale } from '$lib/i18n/locale.svelte';
	import { app } from '$lib/state.svelte';
	import { MenuGroup, MenuItem } from '$lib/ui';
	import { build } from '$lib/version';

	const unreviewed = LANGUAGES.some((language) => !language.reviewed);
</script>

<MenuGroup label={t('Language')}>
	{#each LANGUAGES as language (language.tag)}
		<MenuItem onAction={() => chooseAndReport(app, language.tag)}>
			<span class="w-3 text-accent">{locale.tag === language.tag ? '✓' : ''}</span>
			<!-- Each in its own language, for a screen reader to say it in. -->
			<span lang={language.tag} dir={language.rtl ? 'rtl' : 'ltr'}>{language.name}</span>
			{#if !language.reviewed}<span class="text-muted" aria-hidden="true">*</span>{/if}
		</MenuItem>
	{/each}
</MenuGroup>
{#if unreviewed}
	<p class="m-0 px-2 pt-1 pb-1.5 text-3xs text-muted">{t('* Not checked by a native speaker')}</p>
{/if}

<!-- Where a bug report finds it: the number, and the commit the build is of. -->
<p class="m-0 px-2 pt-1 pb-1.5 text-3xs text-muted">
	{t('Version {version}', { version: build.version })}
	{#if build.commit}<span class="font-mono">{' '}{build.commit}</span>{/if}
</p>
