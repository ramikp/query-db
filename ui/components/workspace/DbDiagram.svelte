<script lang="ts">
  // The database diagram tab: every table and every foreign key of the database (Postgres: of the current schema).
  // Neo4j: every label and the relationships between them.
  // Starts zoomed to fit; hover a table to bring out its keys, click one to open it.
  import { api, errMsg } from '../../lib/api';
  import { allColumnsSql, columnsByTable, fksOf, foreignKeysSql, layoutAll, type Layout } from '../../lib/diagram';
  import { loadGraph } from '../../lib/graph';
  import { duration } from '../../lib/kinds';
  import { fmt, ws } from '../../lib/workspace.svelte';
  import DiagramCanvas from './DiagramCanvas.svelte';
  import Loader, { painted } from '../shared/Loader.svelte';

  const d = $derived(ws.curD!); // only shown while the diagram tab is active

  let shape = $state<Layout | null>(null);
  let err = $state('');
  let info = $state('Loading…');
  let find = $state('');
  let step = $state(''); // what the loader says; '' once drawn

  $effect(() => {
    d.seq;
    const objs = ws.graph ? ws.objs : []; // Neo4j draws what the sidebar lists, so reload when that arrives
    const key = ws.diagramKey(null), kept = ws.diagram(key);
    if (kept) return void ((shape = kept.shape), (info = kept.info ?? ''), (err = ''), (step = ''));
    let gone = false;
    const say = (text: string) => { if (!gone) step = text; };
    (async () => {
      err = '';
      info = '';
      say('Collecting data…');
      try {
        const t0 = performance.now();
        const { fks, cols } = ws.graph ? await loadGraph(objs, say) : await keys(say);
        say('Generating diagram…');
        await painted();
        if (gone) return;
        shape = layoutAll(fks, cols);
        const n = Object.keys(cols).length;
        const link = ws.graph ? 'relationship' : 'foreign key column';
        info = `${fmt(n)} ${ws.noun}${n === 1 ? '' : 's'} · ${fmt(fks.length)} ${link}${fks.length === 1 ? '' : 's'} · ${duration(performance.now() - t0)}`;
        if (n) ws.keepDiagram(key, { shape, info }); // not an empty one: Neo4j's list may still be loading
      } catch (e) {
        if (!gone) ((err = errMsg(e)), (info = ''));
      }
      say('');
    })();
    return () => (gone = true);
  });

  async function keys(say: (text: string) => void) {
    const driver = ws.conn.driver, fkSql = foreignKeysSql(driver, null), colSql = allColumnsSql(driver);
    if (!fkSql || !colSql) throw new Error('Diagrams need foreign keys, which this database doesn’t have.');
    say('Reading foreign keys…');
    const fks = fksOf((await api.runQuery(fkSql, 0)).grid);
    say('Collecting columns…');
    return { fks, cols: columnsByTable((await api.runQuery(colSql, 0)).grid, fks) };
  }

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
    <DiagramCanvas {shape} name="{ws.dbName ?? ws.conn.name}-diagram" onopen={open} fit hint={shape.boxes.length ? '' : `No ${ws.noun}s yet.`} />
  {/if}
  {#if step}<Loader {step} />{/if}
</div>
<footer>
  <span class="title">Database diagram{ws.dbName ? ` · ${ws.dbName}` : ''}</span>
  <input class="find" bind:value={find} placeholder="Find a {ws.noun}" aria-label="Find a {ws.noun}" spellcheck="false"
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
