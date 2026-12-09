<script lang="ts">
  // A table tab's Diagram view: the table, the tables it references (left) and the ones that reference it (right).
  // Click another table to show its diagram. Neo4j: a label, with the labels it has relationships to and from.
  import { api, errMsg } from '../../lib/api';
  import { colsOf, fksOf, foreignKeysSql, layout, type Layout } from '../../lib/diagram';
  import { loadGraph } from '../../lib/graph';
  import { loadTable, ws } from '../../lib/workspace.svelte';
  import DiagramCanvas from './DiagramCanvas.svelte';

  let { table, seq }: { table: string; seq: number } = $props(); // seq: bumped by Refresh, so the diagram reloads

  let shape = $state<Layout | null>(null);
  let err = $state('');

  $effect(() => {
    seq;
    const t = table;
    const objs = ws.graph ? ws.objs : [];
    let gone = false;
    (async () => {
      err = '';
      try {
        if (ws.graph) {
          const g = await loadGraph(objs);
          if (!gone) shape = layout(t, g.fks.filter((f) => f[0] === t || f[2] === t), g.cols);
          return;
        }
        const sql = foreignKeysSql(ws.conn.driver, t);
        const fks = sql ? fksOf((await api.runQuery(sql, 0)).grid) : [];
        const names = [...new Set([t, ...fks.flatMap((f) => [f[0], f[2]])])];
        const grids = await Promise.all(names.map((n) => api.structure(n).catch(() => null))); // another schema's table: no columns
        if (gone) return;
        const cols = Object.fromEntries(names.map((n, i) => [n, colsOf(grids[i], new Set(fks.filter((f) => f[0] === n).map((f) => f[1])))]));
        shape = layout(t, fks, cols);
      } catch (e) {
        if (!gone) err = errMsg(e);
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
</div>

<style>
  .wrap { position: relative; flex: 1; min-height: 0; display: flex; }
  .error { flex: 1; padding: 18px; font-size: 12.5px; color: var(--danger); white-space: pre-wrap; overflow: auto; }
</style>
