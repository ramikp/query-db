<script lang="ts">
  // Insert one row: a field per column. Empty fields are left out, so the column gets its default (or NULL).
  import { api, errMsg } from '../../lib/api';
  import { insertRowSql } from '../../lib/sql';
  import { ws } from '../../lib/workspace.svelte';
  import Modal from '../shared/Modal.svelte';

  let { driver, table, onclose, ondone }: { driver: string; table: string; onclose: () => void; ondone: () => void } = $props();

  type Col = { name: string; type: string; nullable: boolean; dflt: string | null };
  let cols = $state<Col[]>([]);
  let loadErr = $state('');
  let values = $state<Record<string, string>>({});
  const mongo = $derived(driver === 'mongodb');
  const filled = $derived(cols.filter((c) => (values[c.name] ?? '') !== '').map((c): [string, string] => [c.name, values[c.name]]));
  const sql = $derived(insertRowSql(driver, table, filled));

  // Structure rows: name, type, nullable, default, key (MongoDB: field, types, seen, key).
  // svelte-ignore state_referenced_locally
  api.structure(table).then(
    (g) => (cols = g.rows.map((r) => ({ name: r[0] ?? '', type: r[1] ?? '', nullable: r[2] !== 'NO', dflt: driver === 'mongodb' ? null : r[3] }))),
    (e) => (loadErr = errMsg(e)),
  );

  const hint = (c: Col) => (c.dflt ? `default: ${c.dflt}` : c.nullable ? 'NULL' : 'required');

  async function run() {
    await ws.change(mongo ? 'Inserted document' : 'Inserted row', sql);
    ondone();
  }
</script>

<Modal {sql} submit="Add {mongo ? 'document' : 'row'}" width={480} disabled={!cols.length} loading={!cols.length && !loadErr} {run} {onclose}>
  {#snippet title()}Add {mongo ? 'document' : 'row'} to <span class="mono">{table}</span>{/snippet}
  {#each cols as c, i (c.name)}
    <label class="field">
      <span class="k"><span class="ellipsis">{c.name}</span><span class="mono">{c.type}</span></span>
      <!-- svelte-ignore a11y_autofocus -->
      <input class="mono" bind:value={values[c.name]} placeholder={hint(c)} spellcheck="false" autofocus={i === 0} />
    </label>
  {:else}
    <p class="muted">{loadErr || 'Loading columns…'}</p>
  {/each}
  <p class="muted">Leave a field empty to use the column's default.</p>
</Modal>

<style>
  .k { display: flex; justify-content: space-between; gap: 8px; }
  .k .mono { flex: none; font-size: 11.5px; color: var(--text-3); }
</style>
