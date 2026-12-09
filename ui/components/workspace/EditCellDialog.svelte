<script lang="ts">
  // Change one long or multi-line cell (short ones are edited in the grid, see Grid.svelte). The change is kept with
  // the grid's other unsaved changes (onset) until ⌘S saves them.
  import { errMsg } from '../../lib/api';
  import { rowKey } from '../../lib/cell';
  import { updateCellSql } from '../../lib/sql';
  import { RO, ws } from '../../lib/workspace.svelte';
  import Modal from '../shared/Modal.svelte';

  let { table, columns, row, col, current, onclose, onset }: {
    table: string; columns: string[]; row: (string | null)[]; col: number; onclose: () => void;
    current?: string | null; // its unsaved value, if it has one (row has what was loaded: its key picks the row out)
    onset: (value: string | null, keys: [string, string][]) => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  const old = current !== undefined ? current : row[col];
  // svelte-ignore state_referenced_locally
  const column = columns[col];
  let value = $state(old ?? '');
  let isNull = $state(old === null);
  let keys = $state<[string, string][]>([]);
  let loading = $state(true);
  let why = $state(''); // why this cell can't be changed

  // svelte-ignore state_referenced_locally
  rowKey(table, columns, row, column).then(
    (k) => { keys = k; loading = false; },
    (e) => { why = errMsg(e); loading = false; },
  );

  const next = $derived(isNull ? null : value);
  const ready = $derived(!loading && !why && !ws.readOnly);
  const sql = $derived(ready && next !== old ? updateCellSql(ws.conn.driver, table, column, next, keys) : '');

  async function run() {
    onset(next, keys);
  }
</script>

<Modal {sql} submit="Keep change" width={480} disabled={!sql} {loading} {run} {onclose}>
  {#snippet title()}Edit <span class="mono">{table}.{column}</span>{/snippet}
  <!-- svelte-ignore a11y_autofocus -->
  <textarea class="mono" aria-label={column} bind:value rows="4" spellcheck="false" autofocus readonly={ws.readOnly} oninput={() => (isNull = false)} placeholder={isNull ? 'NULL' : ''}></textarea>
  <label class="check"><input type="checkbox" bind:checked={isNull} onchange={() => isNull && (value = '')} />Set NULL</label>
  {#if ws.readOnly || why}<p class="muted">{ws.readOnly ? RO : why}</p>{/if}
</Modal>

<style>
  textarea { padding: 9px 11px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); color: var(--text); font-size: 13px; outline: none; resize: vertical; }
  textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
</style>
