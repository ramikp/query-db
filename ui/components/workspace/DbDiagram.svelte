<script lang="ts">
  // The database diagram tab: every table and every foreign key of the database (Postgres: of the current schema).
  // Starts zoomed to fit; hover a table to bring out its keys, click one to open it.
  import { api, errMsg } from '../../lib/api';
  import { allColumnsSql, columnsByTable, fksOf, foreignKeysSql, layoutAll, type Layout } from '../../lib/diagram';
  import { fmt, ws } from '../../lib/workspace.svelte';
  import DiagramCanvas from './DiagramCanvas.svelte';

  const d = $derived(ws.curD!); // only shown while the diagram tab is active

  let shape = $state<Layout | null>(null);
  let err = $state('');
  let info = $state('Loading…');
  let find = $state('');

  $effect(() => {
    d.seq;
    let gone = false;
    (async () => {
      err = '';
      info = 'Loading…';
      try {
        const driver = ws.conn.driver, fkSql = foreignKeysSql(driver, null), colSql = allColumnsSql(driver);
        if (!fkSql || !colSql) throw new Error('Diagrams need foreign keys, which this database doesn’t have.');
        const t0 = performance.now();
        const fks = fksOf((await api.runQuery(fkSql, 0)).grid);
        const cols = columnsByTable((await api.runQuery(colSql, 0)).grid, fks);
        if (gone) return;
        shape = layoutAll(fks, cols);
        const n = Object.keys(cols).length;
        info = `${fmt(n)} table${n === 1 ? '' : 's'} · ${fmt(fks.length)} foreign key column${fks.length === 1 ? '' : 's'} · ${Math.round(performance.now() - t0)} ms`;
      } catch (e) {
        if (!gone) ((err = errMsg(e)), (info = ''));
      }
    })();
    return () => (gone = true);
  });

  const open = (name: string) => ws.pick(ws.objs.find((o) => o.name === name) ?? { name, kind: 'table' });

  /** Find: scrolls the first table whose name has the text into view. */
  function locate() {
    const q = find.trim().toLowerCase();
    if (!q) return;
    const el = [...document.querySelectorAll<HTMLElement>('.dbdiagram .box')].find((b) => b.getAttribute('aria-label')?.toLowerCase().includes(q));
    el?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    el?.animate([{ boxShadow: '0 0 0 6px var(--focus)' }, { boxShadow: '0 0 0 0 transparent' }], { duration: 1200 });
  }
</script>

<div class="wrap dbdiagram">
  {#if err}
    <div class="error sel-text">{err}</div>
  {:else if shape}
    <DiagramCanvas {shape} name="{ws.dbName ?? ws.conn.name}-diagram" onopen={open} fit hint={shape.boxes.length ? '' : 'No tables yet.'} />
  {/if}
</div>
<footer>
  <span class="title">Database diagram{ws.dbName ? ` · ${ws.dbName}` : ''}</span>
  <input class="find" bind:value={find} placeholder="Find a table" aria-label="Find a table" spellcheck="false"
    onkeydown={(ev) => ev.key === 'Enter' && locate()} />
  <span class="info">{info}</span>
</footer>

<style>
  .wrap { position: relative; flex: 1; min-height: 0; display: flex; }
  .error { flex: 1; padding: 18px; font-size: 12.5px; color: var(--danger); white-space: pre-wrap; overflow: auto; }
  footer { flex: none; display: flex; align-items: center; gap: 12px; height: 44px; padding: 0 12px; border-top: 1px solid var(--border-soft); font-size: 12.5px; }
  .title { font-weight: 600; color: var(--text); }
  .find { width: 200px; height: 28px; padding: 0 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; outline: none; }
  .find:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  .info { margin-left: auto; color: var(--text-3); font-variant-numeric: tabular-nums; }
</style>
