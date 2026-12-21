<script lang="ts">
  // Workspace sidebar: find box, objects grouped by kind (foldable), right-click menu, schema picker at the top.
  import { keys } from '../../lib/platform';
  import { RO, ws, type Obj } from '../../lib/workspace.svelte';
  import Icon from '../icons/Icon.svelte';
  import Switcher from './Switcher.svelte';

  let filterEl = $state<HTMLInputElement>();
  let collapsed = $state<Record<string, boolean>>({}); // groups folded away
  let ctx = $state<{ x: number; y: number; obj: Obj } | null>(null); // right-click menu

  // ⌘K and the empty workspace's "Find a table" bump ws.findTick.
  $effect(() => {
    if (!ws.findTick) return;
    filterEl?.focus();
    filterEl?.select();
  });

  const shown = $derived.by(() => {
    const f = ws.filter.toLowerCase();
    return f ? ws.objs.filter((o) => o.name.toLowerCase().includes(f)) : ws.objs;
  });
  const groups = $derived(
    ([['table', 'Tables'], ['collection', 'Collections'], ['index', 'Indexes'], ['key', 'Keys'], ['string', 'Strings'], ['hash', 'Hashes'], ['list', 'Lists'], ['set', 'Sets'], ['zset', 'Sorted sets'], ['stream', 'Streams'], ['label', 'Labels'], ['relationship', 'Relationships'], ['view', 'Views'], ['function', 'Functions']] as const).map(([kind, title]) => ({
      kind,
      title,
      items: shown.filter((o) => o.kind === kind),
    })),
  );

  /** Name split around the filter match, for highlighting. */
  function parts(name: string): [string, string, string] {
    const f = ws.filter;
    const i = f ? name.toLowerCase().indexOf(f.toLowerCase()) : -1;
    return i < 0 ? [name, '', ''] : [name.slice(0, i), name.slice(i, i + f.length), name.slice(i + f.length)];
  }
</script>

<svelte:window oncontextmenucapture={() => (ctx = null)} onclick={() => (ctx = null)} onkeydown={(e) => e.key === 'Escape' && (ctx = null)} />

<nav class="sb" aria-label="Database objects">
  {#if ws.schemas.all.length}
    <div class="schema">
      <Switcher kind="schema" heading="Schemas in {ws.dbName}" choice={ws.schemas} onpick={(sc) => ws.switchTo('schema', sc)} />
    </div>
  {/if}

  <div class="find">
    <label class="filter">
      <Icon name="search" />
      <input bind:this={filterEl} bind:value={ws.filter} placeholder="Find a {ws.noun}" aria-label="Find a {ws.noun}" onkeydown={(ev) => ev.key === 'Escape' && (ws.filter = '')} />
      {#if ws.filter}
        <button class="clear" onclick={() => (ws.filter = '')} aria-label="Clear filter" data-tip="Clear" data-tip-pos="end"><Icon name="close" size={10} stroke={3} /></button>
      {:else}
        <kbd aria-hidden="true">{keys('⌘K')}</kbd>
      {/if}
    </label>
  </div>

  <div class="list">
    {#if ws.objErr}<p class="sb-err sel-text">{ws.objErr}</p>{/if}
    {#each groups as g (g.kind)}
      {@const home = g.kind === ws.noun}
      {@const shut = collapsed[g.kind] && !ws.filter}
      {#if g.items.length || (home && !ws.filter)}
        <div class="grp">
          <button class="grp-toggle" class:shut aria-expanded={!shut} onclick={() => (collapsed[g.kind] = !collapsed[g.kind])}>
            <Icon name="chevron" size={10} stroke={3} class="caret" />
            {g.title}
            <span class="grp-n">{g.items.length}</span>
          </button>
        </div>
        {#if !shut}
          {#if home && !g.items.length}<p class="sb-empty">No {ws.noun}s yet</p>{/if}
          {#each g.items as o (o.name)}
            {@const [a, m, z] = parts(o.name)}
            {#if g.kind === 'function'}
              <div class="obj fn" title={o.name}><span class="ico k-function mono" aria-hidden="true">fx</span><span class="ellipsis">{a}<mark>{m}</mark>{z}</span></div>
            {:else}
              <button class="obj" class:on={ws.curT?.name === o.name} class:open={ws.openNames.has(o.name)} class:dirty={ws.dirtyNames.has(o.name)} title={ws.dirtyNames.has(o.name) ? `${o.name} (unsaved changes)` : o.name}
                onclick={() => ws.pick(o)} ondblclick={() => ws.pick(o, true)}
                oncontextmenu={(ev) => { ev.preventDefault(); ctx = { x: ev.clientX, y: ev.clientY, obj: o }; }}>
                <span class="ico k-{g.kind}" aria-hidden="true"><Icon name={g.kind === 'view' ? 'eye' : 'table'} size={12} stroke={2.2} /></span>
                <span class="ellipsis name">{a}<mark>{m}</mark>{z}</span>
              </button>
            {/if}
          {/each}
        {/if}
      {/if}
    {/each}
    {#if ws.filter && !groups.some((g) => g.items.length)}<p class="sb-empty">Nothing matches “{ws.filter}”</p>{/if}
  </div>
</nav>

{#if ctx}
  {@const o = ctx.obj}
  <div class="menu ctx" role="menu" aria-label={o.name} style:left="{ctx.x}px" style:top="{ctx.y}px">
    <div class="menu-title ellipsis">{o.name}</div>
    <button role="menuitem" onclick={() => { ws.pick(o, true); ctx = null; }}><Icon name="open" size={14} />Open in tab</button>
    {#if !ws.browse && o.kind !== 'view' && o.kind !== 'function'}<button role="menuitem" class="danger" disabled={ws.readOnly} title={ws.readOnly ? RO : undefined} onclick={() => { ws.truncating = o; ctx = null; }}><Icon name="eraser" size={14} />Truncate {o.kind}…</button>{/if}
    {#if !ws.browse}<button role="menuitem" class="danger" disabled={ws.readOnly} title={ws.readOnly ? RO : undefined} onclick={() => { ws.dropping = o; ctx = null; }}><Icon name="trash" size={14} />Drop {o.kind}…</button>{/if}
  </div>
{/if}

<style>
  .sb { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; } /* the list is the one scroller */
  /* Schema picker: the first row, since it decides what the list below shows. */
  .schema { flex: none; display: flex; border-bottom: 1px solid var(--border-soft); }

  /* Find + New table: one row; the field is a raised pill like the connection card, the + a solid accent circle. */
  /* Search: a flush band across the top of the panel (no inset); the list scrolls under it. */
  .find { flex: none; display: flex; align-items: center; height: 34px; padding-right: 6px; border-bottom: 1px solid var(--border-soft); background: var(--sunken); }
  .filter { flex: 1; min-width: 0; height: 100%; display: flex; align-items: center; gap: 8px; padding: 0 8px 0 14px; color: var(--text-3); }
  .filter:focus-within { color: var(--accent); }
  .filter input { flex: 1; min-width: 0; border: 0; outline: none; background: none; font: inherit; font-size: 13px; color: var(--text); }
  .filter input::placeholder { color: var(--text-3); }
  .filter kbd { flex: none; padding: 1px 7px; border-radius: 999px; background: var(--hover); font: 500 10.5px -apple-system, system-ui, sans-serif; color: var(--text-3); }
  .clear { flex: none; display: grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: 50%; background: var(--hover); color: var(--text-2); cursor: pointer; }
  .clear:hover { background: var(--border); color: var(--text); }
  .list { flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; padding: 0 8px 10px; } /* vertical only */

  /* Group headings stick to the top while their items scroll under them. */
  .grp { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 2px; padding: 12px 0 3px 2px; background: var(--panel, var(--sunken)); }
  .grp-toggle {
    flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; height: 24px; padding: 0 8px 0 6px; border: 0; border-radius: 999px; background: none;
    font: inherit; font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-3); cursor: pointer; text-align: left;
  }
  .grp-toggle:hover { background: var(--hover); color: var(--text-2); }
  .grp-toggle :global(.caret) { flex: none; transition: transform 0.15s; }
  .grp-toggle.shut :global(.caret) { transform: rotate(-90deg); }
  .grp-n { margin-left: auto; font-size: 11px; font-weight: 500; letter-spacing: 0; font-variant-numeric: tabular-nums; }
  .sb-empty { margin: 4px 12px 6px; font-size: 12.5px; color: var(--text-3); }
  .sb-err { margin: 8px; font-size: 12px; color: var(--danger); }

  .obj {
    position: relative; display: flex; align-items: center; gap: 9px; width: 100%; height: 30px; padding: 0 10px 0 8px;
    border: 0; border-radius: 999px; background: none; font: inherit; font-size: 13px; color: var(--text-2); text-align: left; cursor: pointer;
  }
  .obj:hover { background: var(--hover); color: var(--text); }
  .obj.open { color: var(--text); }
  .obj.open .name { font-weight: 500; }
  .obj.on { background: var(--accent-soft); color: var(--accent-text); }
  .obj.on .name { font-weight: 600; }
  .obj.dirty .name { color: var(--changed); font-style: italic; } /* unsaved row changes in a tab */
  .obj.fn { cursor: default; }
  .obj.fn:hover { background: none; color: var(--text-2); }
  .ico { --c: var(--accent); flex: none; display: grid; place-items: center; width: 20px; height: 20px; border-radius: 6px; color: var(--c); background: color-mix(in srgb, var(--c) 13%, transparent); font-size: 9.5px; font-weight: 700; }
  .k-view { --c: var(--kw); }
  .k-collection, .k-label { --c: var(--ok); }
  .k-relationship { --c: var(--kw); }
  .k-function { --c: var(--fn); }
  mark { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; border-radius: 2px; }



  .ctx .menu-title { padding: 4px 10px 6px; font-size: 11px; font-weight: 500; color: var(--text-3); }
  .ctx { position: fixed; top: 0; right: auto; z-index: 50; min-width: 180px; max-width: 260px; }
  @media (prefers-reduced-motion: reduce) { .grp-toggle :global(.caret) { transition: none; } }
</style>
