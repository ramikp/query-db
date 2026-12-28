<script lang="ts">
  // A compact dropdown with search, opening upward (it lives at the bottom of the AI composer).
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';

  type Item = { value: string; label: string; url?: string };
  let { items, value, label, title, onpick, onopen, disabled = false, lead, foot, empty = 'Nothing found' }: {
    items: Item[]; value: string; label: string; title?: string; onpick: (v: string) => void; onopen?: () => void; disabled?: boolean;
    lead?: Snippet<[Item | undefined]>; foot?: { label: string; run: () => void }; empty?: string;
  } = $props();

  let open = $state(false);
  let q = $state('');
  let input = $state<HTMLInputElement>();
  let root = $state<HTMLElement>();
  const shown = $derived(items.filter((i) => i.label.toLowerCase().includes(q.trim().toLowerCase())));
  const cur = $derived(items.find((i) => i.value === value));

  function toggle() {
    open = !open;
    q = '';
    if (open) { onopen?.(); queueMicrotask(() => input?.focus()); }
  }
  function pick(v: string) {
    open = false;
    if (v !== value) onpick(v);
  }
</script>

<svelte:window onclick={(e) => open && !root?.contains(e.target as Node) && (open = false)} onkeydown={(e) => open && e.key === 'Escape' && (open = false)} />

<span class="picker" bind:this={root}>
  <button class="cur" {disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={label} onclick={toggle}>
    {@render lead?.(cur)}<span class="ellipsis">{cur?.label ?? value ?? label}</span><Icon name="chevron" size={11} />
  </button>
  {#if open}
    <div class="dd" role="listbox" aria-label={label}>
      <div class="ptitle"><b>{title ?? label}</b></div>
      {#if items.length > 6}<div class="psearch"><Icon name="search" size={13} /><input bind:this={input} bind:value={q} placeholder="Search…" aria-label="Search" onkeydown={(e) => e.key === 'Enter' && shown[0] && pick(shown[0].value)} /></div>{/if}
      <div class="plist">
        {#each shown as i (i.value)}
          <button role="option" aria-selected={i.value === value} onclick={() => pick(i.value)}>
            {@render lead?.(i)}<span class="ellipsis">{i.label}</span>{#if i.value === value}<Icon name="check" size={13} />{/if}
          </button>
        {:else}<p>{empty}</p>{/each}
      </div>
      {#if foot}<button class="foot" onclick={() => { open = false; foot.run(); }}><Icon name="plus" size={13} />{foot.label}</button>{/if}
    </div>
  {/if}
</span>

<style>
  .picker { display: inline-flex; min-width: 0; }
  .cur { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 170px; min-height: 26px; padding: 0 8px; border: 0; border-radius: 999px; background: none; color: var(--text-2); font: inherit; font-size: 12px; cursor: pointer; }
  .cur:hover:not(:disabled), .cur[aria-expanded='true'] { background: var(--hover); color: var(--text); }
  .cur:disabled { cursor: default; opacity: 0.6; }
  .ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* the same popover as the table and agent lists in the composer: at most 340px wide, above it */
  .dd { position: absolute; left: 0; width: min(340px, 100%); bottom: calc(100% + 8px); z-index: 30; padding: 6px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); box-shadow: var(--shadow); }
  .ptitle { display: flex; align-items: center; justify-content: space-between; padding: 4px 8px 6px; }
  .ptitle b { font-size: 12px; font-weight: 600; color: var(--text-2); }
  .psearch { display: flex; align-items: center; gap: 6px; margin: 0 2px 4px; padding: 6px 8px; border-radius: 8px; background: var(--accent-soft); color: var(--text-3); }
  .psearch input { flex: 1; min-width: 0; border: 0; outline: none; background: none; color: var(--text); font: inherit; font-size: 12.5px; }
  .plist { max-height: clamp(56px, calc(100vh - 290px), 200px); overflow-y: auto; }
  .plist button, .foot { display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 8px; border: 0; border-radius: 8px; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
  .plist button .ellipsis { flex: 1; }
  .plist button:hover, .foot:hover { background: var(--hover); }
  .foot { margin-top: 4px; border-top: 1px solid var(--border); border-radius: 0 0 8px 8px; padding-top: 8px; color: var(--text-3); }
  p { margin: 6px; color: var(--text-3); font-size: 12px; }
</style>
