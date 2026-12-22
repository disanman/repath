<script lang="ts">
	import { Languages } from '@lucide/svelte';
	import { t } from '$lib/i18n';
	import { LANGUAGES } from '$lib/i18n/languages';
	import { Menu } from '$lib/ui';
	import LanguageItems from './LanguageItems.svelte';
</script>

<!-- The icon rather than the name of the language in use: whoever needs this cannot read that one. -->
{#if LANGUAGES.length > 1}
	{#snippet icon()}<Languages />{/snippet}
	<Menu label={icon} bare size="icon" variant="ghost" aria-label={t('Language')} title={t('Language')}>
		<LanguageItems />
	</Menu>
{/if}
