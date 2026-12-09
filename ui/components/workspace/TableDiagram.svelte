<script lang="ts">
  // A table tab's Diagram view: the table, the tables it references (left) and the ones that reference it (right).
  // Click another table to show its diagram. Neo4j: a label, with the labels it has relationships to and from.
  import { api, errMsg } from '../../lib/api';
  import { colsOf, fksOf, foreignKeysSql, layout, type Layout } from '../../lib/diagram';
  import { loadGraph } from '../../lib/graph';
  import { loadTable, ws } from '../../lib/workspace.svelte';
  import DiagramCanvas from './DiagramCanvas.svelte';
  import Loader, { painted } from '../shared/Loader.svelte';

  let { table, seq }: { table: string; seq: number } = $props(); // seq: bumped by Refresh, so the diagram reloads

  let shape = $state<Layout | null>(null);
  let err = $state('');
  let step = $state(''); // what the loader says; '' once drawn

  $effect(() => {
    seq;
    const t = table;
    const objs = ws.graph ? ws.objs : [];
    const key = ws.diagramKey(t), kept = ws.diagram(key);
    if (kept) return void ((shape = kept.shape), (err = ''), (step = ''));
    let gone = false;
    const say = (text: string) => { if (!gone) step = text; };
    /** The last step: draws, unless another table was asked for meanwhile. */
    const draw = async (make: () => Layout) => {
      say('Generating diagram…');
      await painted();
      if (gone) return;
      shape = make();
      if (!ws.graph || objs.length) ws.keepDiagram(key, { shape }); // Neo4j's list may still be loading
    };
    (async () => {
      err = '';
      say('Collecting data…');
      try {
        if (ws.graph) {
          const g = await loadGraph(objs, say);
          await draw(() => layout(t, g.fks.filter((f) => f[0] === t || f[2] === t), g.cols));
          return;
        }
        say('Reading foreign keys…');
        const sql = foreignKeysSql(ws.conn.driver, t);
        const fks = sql ? fksOf((await api.runQuery(sql, 0)).grid) : [];
        const names = [...new Set([t, ...fks.flatMap((f) => [f[0], f[2]])])];
        say('Collecting columns…');
        const grids = await Promise.all(names.map((n) => api.structure(n).catch(() => null))); // another schema's table: no columns
        if (gone) return;
        const cols = Object.fromEntries(names.map((n, i) => [n, colsOf(grids[i], new Set(fks.filter((f) => f[0] === n).map((f) => f[1])))]));
        await draw(() => layout(t, fks, cols));
      } catch (e) {
        if (!gone) err = errMsg(e);
      } finally {
        say('');
      }
    })();
    return () => (gone = true);
  });

  /** Another table's diagram: opened like a sidebar click, in its Diagram view. */
  function open(name: string) {
    ws.pick(ws.objs.find((o) => o.name === name) ?? { name, kind: 'table' });
    const t = ws.curT;
    if (t && t.view !== 'diagram') {
      t.view = 'diagram';
      loadTable(t);
    }
  }
</script>

<div class="wrap">
  {#if err}
    <div class="error sel-text">{err}</div>
  {:else if shape}
    <DiagramCanvas {shape} name="{table}-diagram" onopen={open} hint={shape.boxes.length === 1 ? `No ${ws.graph ? 'relationships' : 'foreign keys'} to or from ${table}.` : ''} />
  {/if}
  {#if step}<Loader {step} />{/if}
</div>

<style>
  .wrap { position: relative; flex: 1; min-height: 0; display: flex; }
  .error { flex: 1; padding: 18px; font-size: 12.5px; color: var(--danger); white-space: pre-wrap; overflow: auto; }
</style>
