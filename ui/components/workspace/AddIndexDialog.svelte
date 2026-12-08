<script lang="ts">
  // Create an index: pick columns (in order), unique or not. The name fills itself in until you type one.
  import { api, errMsg } from '../../lib/api';
  import { createIndexSql } from '../../lib/sql';
  import { ws } from '../../lib/workspace.svelte';
  import Modal from '../shared/Modal.svelte';

  let { driver, table, onclose, ondone }: { driver: string; table: string; onclose: () => void; ondone: () => void } = $props();

  let columns = $state<string[]>([]);
  let loadErr = $state('');
  let picked = $state<string[]>([]);
  let unique = $state(false);
  let custom = $state(''); // a name the user typed
  const name = $derived(custom || `ix_${table}_${picked.join('_') || 'column'}`.replace(/[^\w]+/g, '_'));
  const sql = $derived(createIndexSql(driver, table, name, picked.length ? picked : ['column'], unique));

  // svelte-ignore state_referenced_locally
  api.structure(table).then((g) => (columns = g.rows.map((r) => r[0] ?? '')), (e) => (loadErr = errMsg(e)));

  const toggle = (c: string) => (picked = picked.includes(c) ? picked.filter((x) => x !== c) : [...picked, c]);

  async function run() {
    await ws.change('Created index', createIndexSql(driver, table, name, picked, unique));
    ondone();
  }
</script>

<Modal {sql} submit="Create index" width={480} disabled={!picked.length} loading={!columns.length && !loadErr} {run} {onclose}>
  {#snippet title()}Add index to <span class="mono">{table}</span>{/snippet}
  <div class="field">Columns <small class="muted">in index order</small></div>
  <div class="chips" role="group" aria-label="Columns">
    {#each columns as c (c)}
      {@const n = picked.indexOf(c)}
      <button type="button" class="chip mono" class:on={n >= 0} aria-pressed={n >= 0} onclick={() => toggle(c)}>
        {#if n >= 0}<b>{n + 1}</b>{/if}{c}
      </button>
    {:else}
      <span class="muted">{loadErr || 'Loading columns…'}</span>
    {/each}
  </div>
  <label class="field">
    <span>Name</span>
    <input class="mono" value={name} oninput={(e) => (custom = e.currentTarget.value)} spellcheck="false" />
  </label>
  <label class="check"><input type="checkbox" bind:checked={unique} /><span>Unique: no two rows may share these values</span></label>
</Modal>

<style>
  .field small { display: inline; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; max-height: 150px; overflow: auto; margin-top: -4px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text-2); font-size: 12px; cursor: pointer; }
  .chip:hover { border-color: var(--text-3); color: var(--text); }
  .chip.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent-text); }
  .chip b { display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; background: var(--accent); color: var(--on-accent); font-size: 10px; }
</style>
