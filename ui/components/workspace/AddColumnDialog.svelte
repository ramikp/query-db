<script lang="ts">
  // Add a column to a table: name, type, nullable, default.
  import { addColumnSql, defaultChoices, typeChoices, typeExample, typesFor } from '../../lib/sql';
  import ChoicePicker from '../shared/ChoicePicker.svelte';
  import { ws } from '../../lib/workspace.svelte';
  import Modal from '../shared/Modal.svelte';

  let { driver, table, onclose, ondone }: { driver: string; table: string; onclose: () => void; ondone: () => void } = $props();

  let name = $state('');
  // svelte-ignore state_referenced_locally
  let type = $state(typesFor(driver)[0]); // seeded once; the dialog is remounted per open
  let nullable = $state(true);
  let dflt = $state('');
  const sql = $derived(addColumnSql(driver, table, { name: name || 'column_name', type: type || 'text', nullable, dflt }));

  async function run() {
    await ws.change('Added column', addColumnSql(driver, table, { name, type, nullable, dflt }));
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
  <div class="two">
    <div class="field">
      <span>Type</span>
      <ChoicePicker groups={typeChoices(driver)} bind:value={type} label="Type" custom="Custom type…" placeholder={typeExample(driver)} fallback={typesFor(driver)[0]} />
    </div>
    <div class="field">
      <span>Default</span>
      <ChoicePicker groups={defaultChoices(driver, type)} bind:value={dflt} label="Default" custom="Custom value…" placeholder="'pro', 42, an expression" />
    </div>
  </div>
  <label class="check"><input type="checkbox" bind:checked={nullable} /><span>Allow NULL</span></label>
  {#if !nullable && !dflt.trim()}<p class="muted">A NOT NULL column without a default fails if the table already has rows.</p>{/if}
</Modal>

<style>
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
</style>
