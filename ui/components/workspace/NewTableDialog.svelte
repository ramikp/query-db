<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  // Create a table: a name and its columns (starts with an auto-numbered id). MongoDB: just a collection name.
  import { api } from '../../lib/api';
  import { ID_COLUMN, createTableSql, typesFor, type TableColumn } from '../../lib/sql';
  import Modal from '../shared/Modal.svelte';

  let { driver, oncreated, onclose }: {
    driver: string;
    oncreated: (name: string) => void; // reload the sidebar and open it
    onclose: () => void;
  } = $props();

  const mongo = $derived(driver === 'mongodb');
  const types = $derived(typesFor(driver));
  let name = $state('');
  // svelte-ignore state_referenced_locally
  let cols = $state<TableColumn[]>([ // seeded once; the dialog is remounted per open
    { name: 'id', type: ID_COLUMN[driver] ?? 'bigserial', nullable: false, pk: true },
    { name: '', type: typesFor(driver)[0], nullable: true, pk: false },
  ]);
  const sql = $derived(createTableSql(driver, name || 'table_name', cols));
  const ready = $derived(!!name.trim() && (mongo || cols.some((c) => c.name.trim() && c.type.trim())));

  async function run() {
    await api.runQuery(createTableSql(driver, name, cols), 0);
    oncreated(name.trim());
  }
</script>

<Modal {sql} submit="Create {mongo ? 'collection' : 'table'}" width={560} disabled={!ready} {run} {onclose}>
  {#snippet title()}New {mongo ? 'collection' : 'table'}{/snippet}
  <label class="field">
    <span>Name</span>
    <!-- svelte-ignore a11y_autofocus -->
    <input class="mono" bind:value={name} placeholder={mongo ? 'collection_name' : 'table_name'} autofocus spellcheck="false" />
  </label>

  {#if !mongo}
    <div class="cols" role="group" aria-label="Columns">
      <div class="head"><span>Column</span><span>Type</span><span title="Allow NULL">Null</span><span title="Primary key">Key</span><span></span></div>
      {#each cols as c, i (i)}
        <div class="row">
          <input class="mono" bind:value={c.name} placeholder="column" aria-label="Column {i + 1} name" spellcheck="false" />
          <input class="mono" bind:value={c.type} list="nt-types" aria-label="Column {i + 1} type" spellcheck="false" />
          <input type="checkbox" bind:checked={c.nullable} disabled={c.pk} aria-label="Column {i + 1} allows NULL" />
          <input type="checkbox" bind:checked={c.pk} aria-label="Column {i + 1} is primary key" />
          <button type="button" class="rm" onclick={() => cols.splice(i, 1)} aria-label="Remove column {i + 1}" disabled={cols.length === 1}>
            <Icon name="close" size={12} stroke={2.4} />
          </button>
        </div>
      {/each}
      <datalist id="nt-types">{#each [ID_COLUMN[driver], ...types] as t (t)}<option value={t}></option>{/each}</datalist>
      <button type="button" class="add" onclick={() => cols.push({ name: '', type: types[0], nullable: true, pk: false })}>
        <Icon name="plus" size={12} stroke={2.4} />
        Add column
      </button>
    </div>
  {/if}
</Modal>

<style>
  .cols { display: flex; flex-direction: column; gap: 6px; }
  .head, .row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 40px 40px 28px; align-items: center; gap: 8px; }
  .row input:not([type='checkbox']) { height: 34px; font-size: 12.5px; }
  .row input[type='checkbox'] { justify-self: center; }
  .head { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-3); }
  .head span:nth-child(3), .head span:nth-child(4) { text-align: center; }
  .rm { display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; }
  .rm:hover:not(:disabled) { background: var(--hover); color: var(--danger); }
  .rm:disabled { opacity: 0.3; cursor: default; }
  .add { align-self: flex-start; display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px; border: 0; border-radius: 999px; background: none; color: var(--accent); font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer; }
  .add:hover { background: var(--accent-soft); }
</style>
