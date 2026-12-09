// Reads what Neo4j's diagrams are drawn from.
import { api } from './api';
import { graphShape, relationshipsCypher } from './diagram';
import type { Obj } from './workspace.svelte';

/** `step`: told what is being read, for the loader. */
export async function loadGraph(objs: Obj[], step: (text: string) => void) {
  const labels = objs.filter((o) => o.kind === 'label').map((o) => o.name);
  const sql = relationshipsCypher(objs.filter((o) => o.kind === 'relationship').map((o) => o.name.slice(2, -1))); // listed as [:TYPE]
  step('Finding relationships…');
  const rels = sql ? (await api.runQuery(sql, 0)).grid : null;
  let done = 0;
  const count = () => step(`Collecting properties… ${done} of ${labels.length} labels`);
  count();
  const grids = await Promise.all(labels.map(async (l) => {
    const g = await api.structure(l);
    done++;
    count();
    return g;
  }));
  return graphShape(rels, Object.fromEntries(labels.map((l, i) => [l, grids[i]])));
}
