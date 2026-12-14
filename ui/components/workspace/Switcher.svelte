<script lang="ts">
  // Sidebar-header switcher for the database or Postgres schema: a button with the current one, and a menu to pick another.
  import type { Choice } from '../../lib/workspace.svelte';
  import Icon from '../icons/Icon.svelte';

  let { kind, heading, choice, onpick }: { kind: 'db' | 'schema'; heading: string; choice: Choice; onpick: (name: string) => void } = $props();

  let open = $state(false);
  let q = $state('');
  let wrap = $state<HTMLDivElement>();
  const icon = $derived(kind === 'db' ? 'database' : 'folder');
  const list = $derived(choice.all.filter((d) => d.toLowerCase().includes(q.toLowerCase())));
</script>

<svelte:window onclick={(ev) => wrap?.contains(ev.target as Node) || (open = false)} onkeydown={(e) => e.key === 'Escape' && (open = false)} />

<div class="menu-wrap" bind:this={wrap}>
  <button class="sw" aria-haspopup="menu" aria-expanded={open} aria-label="{heading}: {choice.current ?? 'none'}" onclick={() => { open = !open; q = ''; }}>
    <Icon name={icon} />
    <span class="label">{kind === 'db' ? 'Database' : 'Schema'}</span>
    <span class="ellipsis">{choice.current ?? '—'}</span>
    <Icon name="chevron" size={12} stroke={2.2} />
  </button>
  {#if open}
    <div class="menu" role="menu" aria-label={heading}>
      <div class="menu-title ellipsis">{heading}</div>
      {#if choice.all.length > 8}
        <!-- svelte-ignore a11y_autofocus -->
        <input bind:value={q} placeholder="Find…" aria-label="Find" autofocus />
      {/if}
      <div class="list">
        {#each list as d (d)}
          <button role="menuitemradio" aria-checked={d === choice.current} class:on={d === choice.current} onclick={() => { open = false; onpick(d); }}>
            <Icon name={icon} />
            <span class="ellipsis">{d}</span>
            {#if d === choice.current}<Icon name="check" stroke={2.4} class="tick" />{/if}
          </button>
        {:else}
          <p class="none">No match</p>
        {/each}
      </div>
    </div>
  {/if}
</div>

<style>
  /* A flush full-width band at the top of the sidebar, like the find box below it; its menu opens below (app.css). */
  .menu-wrap { flex: 1 1 auto; min-width: 0; }
  .sw {
    width: 100%; display: flex; align-items: center; gap: 7px; height: 44px; padding: 0 14px;
    border: 0; background: none; color: var(--text); font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer;
  }
  .sw .label { flex: none; font-weight: 400; color: var(--text-3); }
  .sw .ellipsis { flex: 1; text-align: left; }
  .sw:hover, .sw[aria-expanded='true'] { background: var(--hover); }
  .sw :global(svg) { flex: none; color: var(--text-3); }
  .menu { left: 0; width: 100%; }
  .menu button { justify-content: flex-start; gap: 9px; }
  .menu :global(.tick) { margin-left: auto; }
  input { width: calc(100% - 8px); height: 30px; margin: 0 4px 6px; padding: 0 9px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; outline: none; }
  input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  .list { max-height: 320px; overflow-y: auto; }
  .none { margin: 4px 10px 8px; font-size: 12.5px; color: var(--text-3); }
</style>
