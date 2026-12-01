<script lang="ts">
  import { untrack } from 'svelte';
  import { errMsg, type Grid } from '../../lib/api';
  import { rowKey, runUpdate } from '../../lib/cell';
  import { updateCellSql } from '../../lib/sql';
  import { RO, ws } from '../../lib/workspace.svelte';
  import EditCellDialog from '../workspace/EditCellDialog.svelte';

  let { grid, types = {}, structure = false, table, onend }: {
    grid: Grid;
    types?: Record<string, string>; // column → type: numeric columns align right; shown on header hover
    structure?: boolean; // Structure view: Type and Default columns look like code
    table?: string; // the table these rows come from: double-click a cell to edit it
    onend?: () => void; // scrolled near the bottom: load more rows
  } = $props();

  const NUM = /^(int|integer|bigint|smallint|tinyint|mediumint|serial|bigserial|numeric|decimal|real|float|double|money)/i;
  const right = $derived(grid.columns.map((c) => NUM.test(types[c] ?? '')));

  let sel = $state(0);
  let box: HTMLDivElement;

  // Double-click edits a cell in place: Enter shows the statement in the bar below, Enter again runs it.
  // Long or multi-line values open the dialog instead (an <input> would drop their line breaks).
  interface Edit {
    i: number; col: number; value: string; isNull: boolean;
    keys: [string, string][] | null; why: string; confirming: boolean; busy: boolean; error: string;
  }
  let edit = $state<Edit | null>(null);
  let long = $state<{ row: (string | null)[]; col: number } | null>(null);

  const next = $derived(edit?.isNull ? null : (edit?.value ?? null));
  const changed = $derived(!!edit && next !== grid.rows[edit.i]?.[edit.col]);
  const blocked = $derived(ws.readOnly ? RO : (edit?.why ?? ''));
  const sql = $derived(
    table && edit?.keys && changed && !blocked ? updateCellSql(ws.conn.driver, table, grid.columns[edit.col], next, edit.keys) : '',
  );

  async function start(i: number, col: number) {
    if (!table || edit?.busy || (edit?.i === i && edit.col === col)) return;
    const row = grid.rows[i], old = row[col];
    if (old && (old.length > 120 || old.includes('\n'))) {
      edit = null;
      long = { row, col };
      return;
    }
    edit = { i, col, value: old ?? '', isNull: old === null, keys: null, why: '', confirming: false, busy: false, error: '' };
    const e = edit;
    try {
      e.keys = await rowKey(table, grid.columns, row, grid.columns[col]);
    } catch (err) {
      e.why = errMsg(err);
    }
  }

  async function save() {
    const e = edit;
    if (!e || !sql || e.busy) return;
    const row = grid.rows[e.i], v = next;
    e.busy = true;
    e.error = '';
    try {
      await runUpdate(sql);
      row[e.col] = v; // ponytail: shows what you typed, not the server's formatting of it; Refresh re-reads
      if (edit === e) edit = null;
    } catch (err) {
      e.error = errMsg(err);
    } finally {
      e.busy = false;
    }
  }

  /** Enter: first shows the statement, then runs it. Unchanged: just closes. */
  function enter() {
    if (!edit) return;
    if (edit.confirming) save();
    else if (!changed) edit = null;
    else edit.confirming = true;
  }

  function onkey(ev: KeyboardEvent) {
    if (ev.isComposing || (ev.key !== 'Enter' && ev.key !== 'Escape')) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.key === 'Enter') enter();
    else if (!edit?.busy) edit = null;
  }

  function focus(el: HTMLInputElement) {
    el.focus();
    el.select();
  }

  // New result (not more rows appended to this one): select the first row and scroll back to the top.
  $effect(() => {
    grid;
    untrack(() => {
      edit = long = null;
      if (!grid.rows.length) return;
      sel = 0;
      box?.scrollTo(0, 0);
    });
  });

  function onscroll() {
    if (onend && box.scrollTop + box.clientHeight > box.scrollHeight - 400) onend();
  }
</script>

<div class="scroll" bind:this={box} {onscroll}>
  {#if !grid.rows.length}
    <div class="empty">
      {grid.affected ? `${grid.affected} row${grid.affected === 1 ? '' : 's'} affected` : 'No rows'}
    </div>
  {:else}
    <table>
      <thead>
        <tr>
          <th class="n"></th>
          {#each grid.columns as c, i (i)}<th class:r={right[i]} title={types[c]}>{c}</th>{/each}
        </tr>
      </thead>
      <tbody>
        {#each grid.rows as row, i (i)}
          <tr class:sel={i === sel} onclick={() => (sel = i)}>
            <td class="n">{i + 1}</td>
            {#each row as v, j (j)}
              <td class:nul={v === null} class:r={right[j]} class:mono={structure && (j === 1 || j === 3)} class:ty-cell={structure && j === 1} title={v ?? undefined} class:editing={table && edit?.i === i && edit.col === j} ondblclick={() => start(i, j)}>
                {v ?? 'NULL'}
                {#if table && edit?.i === i && edit.col === j}
                  <input {@attach focus} aria-label={grid.columns[j]} bind:value={edit.value} placeholder={edit.isNull ? 'NULL' : ''}
                    readonly={ws.readOnly || edit.busy} spellcheck="false" autocomplete="off" onkeydown={onkey}
                    oninput={() => edit && (edit.isNull = false, edit.confirming = false, edit.error = '')} />
                {/if}
              </td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</div>

{#if table && edit}
  <div class="bar">
    {#if blocked}
      <span class="msg">{blocked}</span>
    {:else if edit.error}
      <span class="msg err sel-text" role="alert">{edit.error}</span>
    {:else if edit.confirming}
      <code class="mono sel-text" title={sql}>{sql || 'Loading…'}</code>
    {:else}
      <span class="msg">Enter to review, Esc to cancel</span>
    {/if}
    {#if !blocked}
      <!-- mousedown keeps the focus in the cell, so Enter and Esc still work -->
      <button disabled={edit.busy || edit.isNull} onmousedown={(ev) => ev.preventDefault()} onclick={() => edit && (edit.value = '', edit.isNull = true, edit.confirming = true, edit.error = '')}>Set NULL</button>
    {/if}
    <button disabled={edit.busy} onclick={() => (edit = null)}>Cancel</button>
    {#if edit.confirming && !blocked}
      <button class="save" disabled={!sql || edit.busy} onclick={save}>{edit.busy ? 'Saving…' : 'Save'}</button>
    {/if}
  </div>
{/if}

{#if long && table}
  <EditCellDialog {table} columns={grid.columns} row={long.row} col={long.col} onclose={() => (long = null)} />
{/if}

<style>
  .scroll { flex: 1; min-height: 0; overflow: auto; background: var(--surface); }
  .empty { padding: 48px 16px; text-align: center; color: var(--text-3); font-size: 13px; }
  table { border-collapse: separate; border-spacing: 0; min-width: 100%; font-size: 12.5px; }
  th {
    position: sticky; top: 0; z-index: 1;
    padding: 9px 16px; text-align: left; white-space: nowrap;
    font-size: 12px; font-weight: 600; color: var(--text-2);
    background: color-mix(in srgb, var(--sunken) 55%, var(--surface)); border-bottom: 1px solid var(--border); border-right: 1px solid var(--border-soft);
  }
  td {
    padding: 8px 16px; max-width: 420px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    border-bottom: 1px solid var(--border-soft); border-right: 1px solid var(--border-soft);
    font-size: 13px; font-variant-numeric: tabular-nums;
  }
  .r { text-align: right; }
  td.mono { font-size: 12px; color: var(--text-2); }
  td.ty-cell { color: var(--accent); }
  tbody tr { cursor: default; }
  tbody tr:hover td { background: var(--row-hover); }
  tr.sel td { background: var(--row-sel); }
  .n { width: 1%; padding: 0 12px; text-align: center; color: var(--text-3); font-size: 12px; }
  .nul { color: var(--text-3); font-style: italic; }
  td.editing { position: relative; }
  td input {
    position: absolute; inset: 0; width: 100%; padding: 0 15px; border: 1px solid var(--accent); outline: none;
    background: var(--surface); color: var(--text); font: inherit; font-style: normal; text-align: inherit;
  }
  .bar { flex: none; display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-top: 1px solid var(--border-soft); background: var(--sunken); font-size: 12.5px; }
  .bar code, .bar .msg { flex: 1; min-width: 0; max-height: 60px; overflow: auto; color: var(--text-2); white-space: pre-wrap; overflow-wrap: anywhere; }
  .bar button { flex: none; height: 26px; padding: 0 11px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; cursor: pointer; }
  .bar button:disabled { opacity: 0.5; cursor: default; }
  .bar .save { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
  .bar .err { color: var(--danger); }
</style>
