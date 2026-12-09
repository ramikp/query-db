<script lang="ts">
  // Open database (the database button in the header, ⌘D): a command palette over the server's databases.
  // Type to filter, ↑/↓ to move, Enter, click or ⌘1–⌘9 to open. ⌘N (or the footer button) turns the search into
  // a name for a new database, with the statement it will run; Enter creates and opens it, Esc goes back.
  import { keys, mod } from '../../lib/platform';
  import { errMsg } from '../../lib/api';
  import { kindColor, kindOf } from '../../lib/kinds';
  import { quoteIdent } from '../../lib/sql';
  import { RO, ws } from '../../lib/workspace.svelte';
  import Palette from '../shared/Palette.svelte';
  import Icon from '../icons/Icon.svelte';

  let { onclose }: { onclose: () => void } = $props();

  let palette = $state<Palette>();
  let listEl = $state<HTMLDivElement>();
  let q = $state('');
  let picked = $state(ws.dbName ?? '');
  let creating = $state(false);
  let busy = $state(false);
  let error = $state('');

  const canCreate = $derived(!ws.mongo && !ws.readOnly); // MongoDB makes a database on first write
  // Current first, then the rest as the server lists them.
  const list = $derived(
    creating ? [] : ws.dbs.all.filter((d) => d.toLowerCase().includes(q.toLowerCase())).sort((a, b) => +(b === ws.dbName) - +(a === ws.dbName)),
  );
  const createSql = $derived(`CREATE DATABASE ${quoteIdent(ws.conn.driver, q.trim() || 'database_name')}`);

  $effect(() => {
    if (list.length && !list.includes(picked)) picked = list[0];
  });

  function mode(on: boolean) {
    creating = on;
    q = '';
    error = '';
  }

  async function attempt(work: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await work();
      palette?.close();
    } catch (e) {
      error = errMsg(e);
    } finally {
      busy = false;
    }
  }

  async function open(db: string) {
    if (db === ws.dbName) return;
    await ws.switchTo('db', db);
    if (ws.dbName !== db) throw new Error(ws.objErr || `Could not open ${db}`);
  }

  const go = (db: string) => attempt(() => open(db));
  const create = () =>
    attempt(async () => {
      const db = q.trim();
      await ws.track(ws.change('Created database', createSql));
      await ws.loadDbs();
      await open(db);
    });

  function onkeydown(ev: KeyboardEvent) {
    if (creating) {
      if (ev.key === 'Escape') return void (ev.preventDefault(), mode(false));
      if (ev.key === 'Enter' && q.trim()) return void (ev.preventDefault(), create());
      return;
    }
    if (ev.key === 'Enter' && picked && ev.target instanceof HTMLInputElement) return void (ev.preventDefault(), go(picked));
    if (mod(ev) && ev.key.toLowerCase() === 'n' && canCreate) return void (ev.preventDefault(), mode(true));
    if (mod(ev) && /^[1-9]$/.test(ev.key) && list[+ev.key - 1]) return void (ev.preventDefault(), go(list[+ev.key - 1])); // ponytail: first 9 rows only
    const d = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (!d || !list.length) return;
    ev.preventDefault();
    picked = list[Math.max(0, Math.min(list.length - 1, list.indexOf(picked) + d))];
    queueMicrotask(() => listEl?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }));
  }
</script>

{#key creating}
  <!-- remounts on mode change so the input refocuses with the right placeholder -->
  <Palette bind:this={palette} bind:value={q} bind:list={listEl} label={creating ? 'New database' : 'Open database'}
    placeholder={creating ? 'Name the new database' : 'Find a database'} icon={creating ? 'plus' : 'search'} {onkeydown} {onclose}>
    {#if creating}
      <div class="preview">
        <p>Runs on {ws.conn.name}, then opens it:</p>
        <pre class="mono sel-text">{createSql}</pre>
      </div>
    {:else}
      <div class="rows" style:--k={kindColor(kindOf(ws.conn.kind))}>
      {#each list as d, i (d)}
        <button type="button" role="option" class="db" aria-selected={d === picked} class:on={d === picked} class:cur={d === ws.dbName}
          onmousemove={() => (picked = d)} onclick={() => go(d)}>
          <Icon name="database" size={15} stroke={1.8} />
          <span class="ellipsis">{d}</span>
          {#if busy && d === picked}<small>Opening…</small>{:else if d === ws.dbName}<Icon name="check" size={14} stroke={2.4} class="tick" />{/if}
          {#if i < 9}<kbd class="num" aria-label="Command {i + 1}">{keys(`⌘${i + 1}`)}</kbd>{/if}
        </button>
      {:else}
        <div class="none">
          <p>{q ? `Nothing matches “${q}”.` : 'This server lists no databases.'}</p>
          {#if canCreate && q.trim()}<button type="button" onclick={() => { const n = q; mode(true); q = n; }}>Create “{q.trim()}”</button>{/if}
        </div>
      {/each}
      </div>
    {/if}

    {#snippet footer()}
      {#if error}
        <p class="err sel-text" role="alert">{error}</p>
      {:else if creating}
        <button type="button" class="new" onclick={() => mode(false)}><Icon name="back" size={14} stroke={2.2} />Back<kbd>esc</kbd></button>
        <span class="keys" aria-hidden="true">{busy ? 'Creating…' : ''}<kbd>↵</kbd>Create</span>
      {:else}
        {#if !ws.mongo}
          <button type="button" class="new" disabled={!canCreate} data-tip={ws.readOnly ? RO : undefined} data-tip-pos="start" onclick={() => mode(true)}>
            <Icon name="plus" size={14} stroke={2.2} />New database<kbd>{keys('⌘N')}</kbd>
          </button>
        {/if}
        <span class="keys" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd>Move <kbd>↵</kbd>Open <kbd>esc</kbd>Close</span>
      {/if}
    {/snippet}
  </Palette>
{/key}

<style>
  /* Dense single-line rows: a database is just a name. */
  .rows { display: flex; flex-direction: column; gap: 1px; }
  .db {
    position: relative; display: flex; align-items: center; gap: 10px; height: 34px; padding: 0 8px 0 12px;
    border: 0; border-radius: 8px; background: none; color: var(--text); font: inherit; font-size: 13.5px; text-align: left; cursor: default;
  }
  .db :global(svg) { flex: none; color: var(--k); }
  .db .ellipsis { flex: 1; min-width: 0; }
  .db.cur { font-weight: 600; }
  .db.on { background: color-mix(in srgb, var(--k) 12%, var(--surface)); }
  .db.on::before { content: ''; position: absolute; left: 3px; top: 9px; bottom: 9px; width: 3px; border-radius: 3px; background: var(--k); }
  .db:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .db small { flex: none; font-size: 11.5px; color: var(--text-3); }
  .db .num { visibility: hidden; }
  .db.on .num { visibility: visible; }
  .preview { padding: 14px 12px; }
  .preview p { margin: 0 0 8px; font-size: 12.5px; color: var(--text-3); }
  .preview pre { margin: 0; padding: 12px 14px; border-radius: 10px; background: var(--sunken); font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
