<script lang="ts">
  // Connections (the plug button in the header): a command palette over every saved connection.
  // Grouped Connected, then Saved. Type to filter, ↑/↓ to move, Enter, click or ⌘1–⌘9 to open. Hovering an open one
  // shows × to disconnect. The selected row takes the database's brand colour, like the path bar's tint.
  import { keys, mod } from '../../lib/platform';
  import { errMsg, type Conn } from '../../lib/api';
  import { hostPort, kindColor, kindOf, tagColor } from '../../lib/kinds';
  import { ws } from '../../lib/workspace.svelte';
  import Badge from '../shared/Badge.svelte';
  import Palette from '../shared/Palette.svelte';
  import Icon from '../icons/Icon.svelte';

  let { all, openIds, onopen, ondisconnect, onnew, onclose }: {
    all: Conn[];
    openIds: string[];
    onopen: (id: string) => Promise<void>; // throws on failure: the palette stays open and shows why
    ondisconnect: (id: string) => void;
    onnew: () => void;
    onclose: () => void;
  } = $props();

  let palette = $state<Palette>();
  let listEl = $state<HTMLDivElement>();
  let q = $state('');
  let picked = $state(ws.conn.id);
  let busy = $state<string | null>(null);
  let error = $state('');

  const list = $derived(
    all
      .filter((c) => `${c.name} ${c.kind} ${c.host} ${c.database} ${c.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => +openIds.includes(b.id) - +openIds.includes(a.id) || (b.last_used ?? 0) - (a.last_used ?? 0)),
  );

  $effect(() => {
    if (list.length && !list.some((c) => c.id === picked)) picked = list[0].id;
  });

  const addNew = () => { palette?.close(); onnew(); };

  async function go(id: string) {
    if (busy) return;
    if (id === ws.conn.id) return palette?.close();
    busy = id;
    error = '';
    try {
      await onopen(id); // on success App remounts the workspace, which closes this
    } catch (e) {
      error = `Could not connect: ${errMsg(e)}`;
    } finally {
      busy = null;
    }
  }

  function onkeydown(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && picked && ev.target instanceof HTMLInputElement) return void (ev.preventDefault(), go(picked));
    if (mod(ev) && ev.key.toLowerCase() === 'n') return void (ev.preventDefault(), addNew());
    if (mod(ev) && /^[1-9]$/.test(ev.key) && list[+ev.key - 1]) return void (ev.preventDefault(), go(list[+ev.key - 1].id)); // ponytail: first 9 rows only
    const d = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (!d || !list.length) return;
    ev.preventDefault();
    const i = list.findIndex((c) => c.id === picked);
    picked = list[Math.max(0, Math.min(list.length - 1, i + d))].id;
    queueMicrotask(() => listEl?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }));
  }
</script>

<Palette bind:this={palette} bind:value={q} bind:list={listEl} label="Connections" placeholder="Find a connection" {onkeydown} {onclose}>
  {#each list as c, i (c.id)}
    {@const isOpen = openIds.includes(c.id)}
    {@const current = c.id === ws.conn.id}
    {#if i === 0 || isOpen !== openIds.includes(list[i - 1].id)}
      <div class="group" role="presentation">{isOpen ? 'Connected' : 'Saved'}</div>
    {/if}
    <div class="row" style:--k={kindColor(kindOf(c.kind))}>
      <button type="button" role="option" aria-selected={c.id === picked} class:on={c.id === picked}
        onmousemove={() => (picked = c.id)} onclick={() => go(c.id)}>
        <span class="logo"><Badge kind={c.kind} />{#if isOpen}<i class="live" title="Connected"></i>{/if}</span>
        <span class="text">
          <b class="ellipsis">{c.name}</b>
          <small class="ellipsis">{c.driver === 'sqlite' ? c.database : hostPort(c)}</small>
        </span>
        {#each c.tags as t (t)}<span class="tag" style:--t={tagColor(t)}>{t}</span>{/each}
        {#if busy === c.id}<span class="state">Connecting…</span>{:else if current}<span class="state">Current</span>{/if}
        {#if i < 9}<kbd class="num" aria-label="Command {i + 1}">{keys(`⌘${i + 1}`)}</kbd>{/if}
      </button>
      {#if isOpen && !current}
        <button type="button" class="x" aria-label="Disconnect {c.name}" data-tip="Disconnect" data-tip-pos="end" onclick={() => ondisconnect(c.id)}><Icon name="close" size={11} stroke={2.6} /></button>
      {/if}
    </div>
  {:else}
    <div class="none">
      <p>{q ? `Nothing matches “${q}”.` : 'No saved connections yet.'}</p>
      <button type="button" onclick={addNew}>Add a connection</button>
    </div>
  {/each}

  {#snippet footer()}
    {#if error}
      <p class="err sel-text" role="alert">{error}</p>
    {:else}
      <button type="button" class="new" onclick={addNew}><Icon name="plus" size={14} stroke={2.2} />New connection<kbd>{keys('⌘N')}</kbd></button>
      <span class="keys" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd>Move <kbd>↵</kbd>Open <kbd>esc</kbd>Close</span>
    {/if}
  {/snippet}
</Palette>

<style>
  .live { position: absolute; right: -3px; bottom: -3px; width: 10px; height: 10px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 2.5px var(--surface); }
  .on .live { box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--k) 12%, var(--surface)); }
  .tag { flex: none; font-size: 10px; padding: 2px 7px; }
</style>
