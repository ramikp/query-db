<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  // Confirm dropping a table, view or collection: the name must be typed first.
  import { dropSql } from '../../lib/sql';
  import { ws } from '../../lib/workspace.svelte';
  import Modal from '../shared/Modal.svelte';

  let { driver, kind, name, onclose, ondone }: { driver: string; kind: string; name: string; onclose: () => void; ondone: () => void } = $props();

  let typed = $state('');
  const sql = $derived(dropSql(driver, kind, name));

  async function run() {
    await ws.change(`Dropped ${kind}`, sql);
    ondone();
  }
</script>

<Modal {sql} submit="Drop {kind}" danger width={440} disabled={typed !== name} {run} {onclose}>
  {#snippet icon()}<Icon name="trash" size={18} />{/snippet}
  {#snippet title()}Drop {kind} <span class="mono">{name}</span>?{/snippet}
  <p class="warn">This permanently deletes the {kind}{kind === 'view' ? '' : ' and all its data'}. It can't be undone.</p>
  <label class="field">
    <span>Type <b class="mono">{name}</b> to confirm</span>
    <!-- svelte-ignore a11y_autofocus -->
    <input class="mono" bind:value={typed} autofocus spellcheck="false" />
  </label>
</Modal>

<style>
  .warn { font-size: 13px; line-height: 1.5; color: var(--text-2); }
  b { color: var(--text); font-weight: 600; }
</style>
