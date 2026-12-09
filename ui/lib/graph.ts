// Reads what Neo4j's diagrams are drawn from.
import { api } from './api';
import { graphShape, relationshipsCypher } from './diagram';
import type { Obj } from './workspace.svelte';

export async function loadGraph(objs: Obj[]) {
  const labels = objs.filter((o) => o.kind === 'label').map((o) => o.name);
  const sql = relationshipsCypher(objs.filter((o) => o.kind === 'relationship').map((o) => o.name.slice(2, -1))); // listed as [:TYPE]
  const rels = sql ? (await api.runQuery(sql, 0)).grid : null;
  const grids = await Promise.all(labels.map((l) => api.structure(l)));
  return graphShape(rels, Object.fromEntries(labels.map((l, i) => [l, grids[i]])));
}
