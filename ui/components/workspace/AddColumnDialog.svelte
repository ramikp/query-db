<script lang="ts">
  // Add a column to a table: name, type, nullable, default.
  import { api } from '../../lib/api';
  import { addColumnSql, typesFor } from '../../lib/sql';
  import Modal from '../shared/Modal.svelte';

  let { driver, table, onclose, ondone }: { driver: string; table: string; onclose: () => void; ondone: () => void } = $props();

  let name = $state('');
  // svelte-ignore state_referenced_locally
  let type = $state(typesFor(driver)[0]); // seeded once; the dialog is remounted per open
  let nullable = $state(true);
  let dflt = $state('');
  const sql = $derived(addColumnSql(driver, table, { name: name || 'column_name', type: type || 'text', nullable, dflt }));

  async function run() {
    await api.runQuery(addColumnSql(driver, table, { name, type, nullable, dflt }), 0);
    ondone();
  }
</script>

<Modal {sql} submit="Add column" disabled={!name.trim() || !type.trim()} {run} {onclose}>
  {#snippet title()}Add column to <span class="mono">{table}</span>{/snippet}
  <label class="field">
    <span>Name</span>
    <!-- svelte-ignore a11y_autofocus -->
    <input class="mono" bind:value={name} placeholder="column_name" autofocus spellcheck="false" />
  </label>
  <label class="field">
    <span>Type</span>
    <input class="mono" bind:value={type} list="ac-types" spellcheck="false" />
    <datalist id="ac-types">{#each typesFor(driver) as t (t)}<option value={t}></option>{/each}</datalist>
  </label>
  <label class="field">
    <span>Default</span>
    <input class="mono" bind:value={dflt} placeholder="none, or e.g. 'free', 0, now()" spellcheck="false" />
  </label>
  <label class="check"><input type="checkbox" bind:checked={nullable} /><span>Allow NULL</span></label>
  {#if !nullable && !dflt.trim()}<p class="muted">A NOT NULL column without a default fails if the table already has rows.</p>{/if}
</Modal>
