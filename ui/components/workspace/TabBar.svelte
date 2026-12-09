<script lang="ts">
  // Open tabs along the top of the sheet: the active one is a rounded tab in the stage's colour, flaring out at the
  // bottom into what's below (no borders: the colour does the work). They shrink as more
  // open, down to a minimum, then the row scrolls (the wheel scrolls it sideways) and keeps the active tab in view.
  // Preview (single-click) tabs are in italics; double-click keeps one; middle-click closes.
  import { tabLabel, unsaved, ws } from '../../lib/workspace.svelte';
  import Icon from '../icons/Icon.svelte';

  let row = $state<HTMLDivElement>();
  $effect(() => {
    ws.tab;
    row?.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
</script>

<div class="strip" data-tauri-drag-region>
  {#if ws.tabs.length}
    <div class="tabs" role="tablist" bind:this={row} onwheel={(ev) => { if (row && !ev.deltaX) row.scrollLeft += ev.deltaY; }}>
      {#each ws.tabs as t (t.id)}
        {@const preview = t.type === 'table' && t.preview}
        {@const label = tabLabel(t, ws.noun)}
        {@const dirty = unsaved(t) > 0}
        <span class="tab" class:on={ws.tab === t.id} class:preview class:dirty>
          <button role="tab" aria-selected={ws.tab === t.id} title={dirty ? `${label} (unsaved changes)` : preview ? `${label} (preview: double-click to keep)` : label}
            onclick={() => ws.select(t.id)} ondblclick={() => ws.keep(t.id)} onauxclick={(ev) => ev.button === 1 && ws.askClose(t.id)}>
            <Icon name={t.type === 'query' ? 'query' : t.type === 'create' ? 'tableAdd' : t.type === 'diagram' ? 'diagram' : t.kind === 'view' ? 'eye' : 'table'} size={14} stroke={1.9} />
            <span class="ellipsis">{label}</span>
          </button>
          <button class="x" onclick={() => ws.askClose(t.id)} aria-label="Close {label}" title="Close tab">
            {#if dirty}<b class="dot" aria-label="Unsaved changes"></b>{/if}<Icon name="close" size={10} stroke={2.4} />
          </button>
        </span>
      {/each}
    </div>
  {/if}
</div>

<style>
  .strip { flex: 1; min-width: 0; display: flex; align-items: center; gap: 2px; }

  /* The row scrolls, so nothing in it uses data-tip tooltips (they'd be clipped). */
  .tabs { flex: 0 1 auto; min-width: 0; height: 100%; display: flex; gap: 2px; padding-right: 12px; /* room for the last flare */ overflow-x: auto; scrollbar-width: none; }
  .tab {
    position: relative; flex: 0 1 auto; min-width: 92px; max-width: 200px; display: flex; align-items: center;
    border-radius: 12px 12px 0 0; color: var(--text-3); transition: color 0.12s, background 0.12s;
  }
  .tab:hover { color: var(--text-2); background: color-mix(in srgb, var(--hover) 50%, transparent); }
  .tab.on { z-index: 1; color: var(--text); background: var(--surface); }
  /* Outward curves at the bottom corners, filled with the tab's colour. */
  .tab.on::before, .tab.on::after { content: ''; position: absolute; bottom: 0; width: 12px; height: 12px; pointer-events: none; }
  .tab.on::before { left: -12px; background: radial-gradient(circle at 0 0, transparent 11.5px, var(--surface) 12px); }
  .tab.on::after { right: -12px; background: radial-gradient(circle at 100% 0, transparent 11.5px, var(--surface) 12px); }
  .tab:first-child::before { display: none; } /* flush with the sheet's left edge */

  .tab button:first-child {
    flex: 1; min-width: 0; height: 100%; display: flex; align-items: center; gap: 8px; padding: 0 6px 0 14px; border: 0; background: none;
    color: inherit; font: inherit; font-size: 13px; font-weight: 450; letter-spacing: -0.005em; white-space: nowrap; cursor: pointer;
  }
  .tab.on button:first-child { font-weight: 550; }
  .tab :global(svg) { flex: none; }
  .tab button:first-child :global(svg) { opacity: 0.75; }
  .tab.on button:first-child :global(svg) { opacity: 1; color: var(--accent); }
  .tab.preview .ellipsis { font-style: italic; }
  /* Close: a 20px rounded square on the text's centre line. */
  .x {
    flex: none; display: grid; place-items: center; width: 20px; height: 20px; margin-right: 8px; padding: 0; border: 0; border-radius: 6px;
    background: none; color: var(--text-3); cursor: pointer; transition: opacity 0.12s, background 0.12s;
  }
  .tab:not(.on):not(:hover) .x:not(:focus-visible) { opacity: 0; } /* always on the active tab, on hover for the rest */
  .x:hover { background: var(--hover); color: var(--text); }
  /* Unsaved changes: the name turns amber and a dot stands in for the close button until it's hovered. */
  .tab.dirty .ellipsis { color: var(--changed); }
  .x .dot { display: none; width: 8px; height: 8px; border-radius: 999px; background: var(--changed); }
  .tab.dirty:not(.on):not(:hover) .x:not(:focus-visible) { opacity: 1; } /* the dot shows on every tab */
  .tab.dirty:not(:hover) .x:not(:focus-visible) .dot { display: block; }
  .tab.dirty:not(:hover) .x:not(:focus-visible) :global(svg) { display: none; }

  @media (prefers-reduced-motion: reduce) { .tab { transition: none; } }
</style>
