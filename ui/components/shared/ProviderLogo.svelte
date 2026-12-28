<script lang="ts">
  // A provider's brand mark (public/providers, from Simple Icons), drawn in the text colour so it fits both themes.
  import { SERVERS } from '../../lib/ai-servers';
  import Icon from '../icons/Icon.svelte';

  let { url, size = 18 }: { url: string; size?: number } = $props();
  const logo = $derived(SERVERS.find((v) => v.url === url)?.logo);
</script>

{#if logo}
  <i aria-hidden="true" style:--img="url(/providers/{logo}.svg)" style:width="{size}px" style:height="{size}px"></i>
{:else}
  <Icon name="plug" {size} />
{/if}

<style>
  i { display: block; flex: none; background: currentColor; -webkit-mask: var(--img) center / contain no-repeat; mask: var(--img) center / contain no-repeat; }
</style>
