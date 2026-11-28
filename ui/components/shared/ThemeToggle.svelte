<script lang="ts">
  import { isMac } from '../../lib/platform';
  import { setTheme, theme, type ThemeChoice } from '../../lib/theme.svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/icons';

  const options: { value: ThemeChoice; label: string; icon: IconName }[] = [
    { value: 'system', label: isMac ? 'Match macOS' : 'Match system', icon: 'monitor' },
    { value: 'light', label: 'Light', icon: 'sun' },
    { value: 'dark', label: 'Dark', icon: 'moon' },
  ];

  // compact: one small button that cycles Match macOS → Light → Dark (the workspace sidebar); otherwise all three.
  let { compact = false }: { compact?: boolean } = $props();
  const cur = $derived(options.find((o) => o.value === theme.choice) ?? options[0]);
  const next = $derived(options[(options.indexOf(cur) + 1) % options.length]);
</script>

{#if compact}
  <button class="one" aria-label="Theme: {cur.label}. Switch to {next.label}" data-tip="Theme: {cur.label}" data-tip-pos="end" onclick={() => setTheme(next.value)}>
    <Icon name={cur.icon} size={15} />
  </button>
{:else}
<div class="toggle" role="group" aria-label="Theme">
  {#each options as o (o.value)}
    <button
      class:on={theme.choice === o.value}
      aria-pressed={theme.choice === o.value}
      aria-label="{o.label} theme"
      title={o.label}
      onclick={() => setTheme(o.value)}
    >
      <Icon name={o.icon} />
    </button>
  {/each}
</div>
{/if}

<style>
  .toggle { display: inline-flex; flex: none; padding: 2px; gap: 1px; border-radius: 999px; background: var(--hover); }
  button {
    display: inline-flex; align-items: center; justify-content: center;
    width: 26px; height: 24px; border: 0; border-radius: 999px;
    background: none; color: var(--text-3); cursor: pointer;
  }
  button:hover { color: var(--text); }
  .one { width: 28px; height: 28px; color: var(--text-2); }
  .one:hover { background: var(--hover); }
  button.on { background: var(--surface); color: var(--text); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15); }
</style>
