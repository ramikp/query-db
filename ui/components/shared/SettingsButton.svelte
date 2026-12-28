<script lang="ts">
  import { keys } from '../../lib/platform';
  import { openSettings } from '../../lib/settings.svelte';
  import Icon from '../icons/Icon.svelte';
</script>

<button aria-label="Settings" aria-haspopup="dialog" data-tip={keys('Settings  ⌘,')} data-tip-pos="end" onclick={() => openSettings()}><Icon name="settings" size={15} /></button>

<style>
  button { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: none; color: var(--text-2); cursor: pointer; }
  button:hover { background: var(--hover); color: var(--text); }
</style>
