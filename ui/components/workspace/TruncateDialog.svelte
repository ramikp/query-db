<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  // Confirm emptying a table or collection: the name must be typed first. The table itself stays.
  import { truncateSql } from '../../lib/sql';
  import { ws } from '../../lib/workspace.svelte';
  import Modal from '../shared/Modal.svelte';

  let { driver, kind, name, onclose, ondone }: { driver: string; kind: string; name: string; onclose: () => void; ondone: () => void } = $props();

  let typed = $state('');
  const sql = $derived(truncateSql(driver, name));

  async function run() {
    await ws.change(`Truncated ${kind}`, sql);
    ondone();
  }
</script>

<Modal {sql} submit="Truncate {kind}" danger width={440} disabled={typed !== name} {run} {onclose}>
  {#snippet icon()}<Icon name="eraser" size={18} />{/snippet}
  {#snippet title()}Truncate {kind} <span class="mono">{name}</span>?{/snippet}
  <p class="warn">This permanently deletes every row in the {kind}. The {kind} itself stays. It can't be undone.</p>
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
