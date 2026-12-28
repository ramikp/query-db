<script lang="ts">
  // A result grid. With `table` (a table's rows, or a query's rows from one table) its rows can be changed: double-click
  // a cell to edit it, Del marks the selected row for deletion, Add row puts a new row at the bottom. The changes are
  // kept on `host` (the tab, so switching tabs keeps them) and highlighted until ⌘S saves them all or Discard drops them.
  import { untrack } from 'svelte';
  import { api, errMsg, type Grid } from '../../lib/api';
  import { rowKey } from '../../lib/cell';
  import { addedSql, counts, idOf, newPending, rowId, rowSql, summary, type Pending, type RowChange } from '../../lib/pending';
  import { keys as keyTip, mod } from '../../lib/platform';
  import { copyRow, general, prefs } from '../../lib/prefs.svelte';
  import { RO, ws } from '../../lib/workspace.svelte';
  import Icon from '../icons/Icon.svelte';
  import NoRows from '../icons/NoRows.svelte';
  import EditCellDialog from '../workspace/EditCellDialog.svelte';

  type Row = (string | null)[];
  type Keys = [string, string][];

  let { grid, types = {}, structure = false, table, first = 1, hidden = [], adding = $bindable(false), host, onsaved }: {
    grid: Grid;
    hidden?: string[]; // columns not shown
    adding?: boolean; // set it to add a new row at the bottom (needs table); it's reset at once
    host?: { pending?: Pending | null; preview?: boolean }; // keeps the unsaved changes: the tab
    onsaved?: () => void; // after a save (e.g. reload; saved changes are already shown in the grid)
    types?: Record<string, string>; // column → type: numeric columns align right; shown on header hover
    structure?: boolean; // Structure view: Type and Default columns look like code
    table?: string; // the table these rows come from: their cells can be changed
    first?: number; // the first row's number (a later page starts past 1)
  } = $props();

  const NUM = /^(int|integer|bigint|smallint|tinyint|mediumint|serial|bigserial|numeric|decimal|real|float|double|money)/i;
  const right = $derived(grid.columns.map((c) => NUM.test(types[c] ?? '')));

  // Unsaved changes: `cur` whichever table they're for (the bar offers to save them), `mine` when they're this grid's.
  const cur = $derived(table ? (host?.pending ?? null) : null);
  const mine = $derived(table && cur?.table === table ? cur : null);
  const total = $derived(counts(cur).all);
  let busy = $state(false); // saving
  let error = $state(''); // the last save, delete or edit that failed

  /** The kept changes for this grid's table, made on first use; null when they can't be made. */
  function changes(): Pending | null {
    if (!table || !host) return null;
    if (ws.readOnly) return void (error = RO), null;
    if (host.pending && host.pending.table !== table) {
      if (counts(host.pending).all) return void (error = `Save or discard the changes to ${host.pending.table} first.`), null;
      host.pending = null;
    }
    host.pending ??= newPending(table);
    if (host.preview) host.preview = false; // a tab with changes isn't replaced by the next single click
    error = '';
    return host.pending;
  }

  /** The kept change for `keys`' row, made if there's none yet. */
  function rowChange(p: Pending, keys: Keys): [string, RowChange] {
    if (!p.pk.length) p.pk = keys.map(([k]) => k);
    const id = rowId(keys);
    if (!p.rows[id]) p.rows[id] = { keys, set: {}, del: false };
    return [id, p.rows[id]];
  }

  /** Drops a row's change once nothing is left of it. */
  function tidy(p: Pending, id: string) {
    const r = p.rows[id];
    if (r && !r.del && !Object.keys(r.set).length) delete p.rows[id];
  }

  const changeOf = (row: Row): RowChange | undefined => {
    const id = mine && idOf(mine, grid.columns, row);
    return id ? mine!.rows[id] : undefined;
  };

  // New rows: a box per column at the bottom. Empty boxes are left out of the INSERT, so those columns get their default.
  type ColInfo = { nullable: boolean; dflt: string | null; type: string; pk: boolean };
  let info = $state<Record<string, ColInfo>>({}); // from the table's structure, for the boxes' hints
  let infoFor = '';
  let infoDone = $state(false); // the structure has answered (or failed): until then an empty table's header isn't known
  function loadInfo() {
    if (!table || infoFor === table) return;
    const t = (infoFor = table);
    infoDone = false;
    api.structure(t).then((g) => {
      if (table === t) info = Object.fromEntries(g.rows.map((r) => [r[0] ?? '', { nullable: r[2] !== 'NO', dflt: r[3], type: r[1] ?? '', pk: /PRI/i.test(r[4] ?? '') }]));
    }, () => {}).finally(() => { if (table === t) infoDone = true; });
  }
  // An empty table may not report its columns: then the structure's names stand in.
  $effect(() => { if (table && !grid.columns.length) untrack(loadInfo); }); // so an empty table still shows its header
  const names = $derived(grid.columns.length ? grid.columns : Object.keys(info));
  // hidden columns come back while there are new rows, so a required one can still be filled in
  const shown = $derived(names.map((_, i) => i).filter((i) => mine?.added.length || !hidden.includes(names[i])));
  const waiting = $derived(!!table && !grid.columns.length && !grid.rows.length && !grid.affected && !infoDone);
  const hint = (c: string) => {
    const i = info[c];
    if (!i) return '';
    if (/^nextval\(/i.test(i.dflt ?? '') || (i.pk && /int/i.test(i.type))) return 'auto'; // a sequence, or SQLite's rowid key
    return i.dflt ? `default ${i.dflt}` : i.nullable && !i.pk ? 'NULL' : 'required';
  };

  let focusNew = $state(-1); // the new row whose first box takes the focus
  $effect(() => {
    if (!adding) return;
    untrack(() => {
      adding = false;
      const p = changes();
      if (!p) return;
      edit = null;
      sel = -1;
      loadInfo();
      p.added.push({});
      focusNew = p.added.length - 1;
    });
  });
  // back on a tab with new rows: their hints
  $effect(() => {
    if (mine?.added.length) untrack(loadInfo);
  });

  function addedKey(ev: KeyboardEvent, k: number) {
    if (ev.isComposing || ev.key !== 'Escape' || !mine) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (Object.values(mine.added[k]).every((v) => !v)) mine.added.splice(k, 1); // Esc on an empty new row takes it away
    else (ev.currentTarget as HTMLElement).blur();
  }

  let sel = $state(-1); // no row is selected until one is clicked
  let box: HTMLDivElement;

  // Double-click edits a cell in place: Enter (or clicking elsewhere) keeps the new value, Esc drops it.
  // Long or multi-line values open the dialog instead (an <input> would drop their line breaks).
  interface Edit { i: number; col: number; value: string; isNull: boolean; was: string | null; keys: Keys | null; ready: Promise<Keys | null>; why: string }
  let edit = $state<Edit | null>(null);
  let long = $state<{ row: Row; col: number; value: string | null } | null>(null);

  const blocked = $derived(ws.readOnly ? RO : (edit?.why ?? ''));

  /** A cell's value: its unsaved one if it has one. */
  const valueOf = (row: Row, col: number, ch = changeOf(row)) => (ch && grid.columns[col] in ch.set ? ch.set[grid.columns[col]] : row[col]);

  function start(i: number, col: number) {
    if (!table || busy || (edit?.i === i && edit.col === col)) return;
    if (edit) keep();
    const row = grid.rows[i], ch = changeOf(row);
    if (ch?.del) return;
    const was = valueOf(row, col, ch);
    if (was && (was.length > 120 || was.includes('\n'))) {
      long = { row, col, value: was };
      return;
    }
    const ready = rowKey(table, grid.columns, row, grid.columns[col]);
    edit = { i, col, value: was ?? '', isNull: was === null, was, keys: null, ready: ready.catch(() => null), why: '' };
    const e = edit;
    ready.then((k) => (e.keys = k), (err) => (e.why = errMsg(err)));
  }

  /** Keeps a cell's new value with the unsaved changes (or drops its change, back at the loaded value). */
  function setCell(row: Row, col: number, v: string | null, keys: Keys) {
    const p = changes();
    if (!p) return;
    const [id, r] = rowChange(p, keys), c = grid.columns[col];
    if (v === row[col]) delete r.set[c];
    else r.set[c] = v;
    tidy(p, id);
  }

  /** Ends the inline edit, keeping its value if it changed (Enter, a click elsewhere, ⌘S). */
  async function keep() {
    const e = edit;
    edit = null;
    if (!e || ws.readOnly) return;
    const v = e.isNull ? null : e.value;
    if (v === e.was) return;
    const k = e.keys ?? (await e.ready);
    if (k) setCell(grid.rows[e.i], e.col, v, k);
    else error = e.why || 'This row can’t be picked out by its primary key.';
  }

  function onkey(ev: KeyboardEvent) {
    if (ev.isComposing || (ev.key !== 'Enter' && ev.key !== 'Escape')) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.key === 'Enter') keep();
    else edit = null;
  }

  // Right-click menu on a cell: copy the value or the row, edit the cell, delete the row.
  let ctx = $state<{ x: number; y: number; i: number; j: number } | null>(null);
  // The row as a JSON object of the columns on screen: NULL is null, numbers are numbers (by the column's type where it's
  // known, else when the text is a plain number), everything else text.
  const PLAIN = /^-?(0|[1-9]\d*)(\.\d+)?$/;
  function rowJson(row: Row) {
    const out: Record<string, string | number | null> = {};
    for (const j of shown) {
      const v = valueOf(row, j) ?? null;
      const typed = types[grid.columns[j]] !== undefined;
      out[grid.columns[j]] = v !== null && (typed ? right[j] : PLAIN.test(v)) && isFinite(+v) && v.trim() !== '' ? +v : v;
    }
    return JSON.stringify(out, null, 2);
  }
  const copy = (text: string) => void navigator.clipboard.writeText(text).catch(() => {});
  function openMenu(ev: MouseEvent, i: number, j: number) {
    ev.preventDefault();
    ev.stopPropagation();
    sel = i;
    ctx = { x: Math.min(ev.clientX, innerWidth - 200), y: Math.min(ev.clientY, innerHeight - 170), i, j };
  }

  /** Del: marks the row for deletion, or unmarks it. */
  async function toggleDelete(i: number) {
    if (!table || busy || i < 0 || i >= grid.rows.length) return;
    if (ws.readOnly) return void (error = RO);
    let k: Keys;
    try {
      k = await rowKey(table, grid.columns, grid.rows[i], grid.columns[0]);
    } catch (err) {
      return void (error = errMsg(err));
    }
    const p = changes();
    if (!p) return;
    const [id, r] = rowChange(p, k);
    r.del = !r.del;
    tidy(p, id);
  }

  function discard() {
    if (busy || !host) return;
    host.pending = null;
    edit = null;
    error = '';
  }

  /** ⌘S: runs every kept change, one statement each (logged in history). A failure stops there and keeps the rest. */
  async function save() {
    if (busy || !host) return;
    if (edit) await keep();
    const p = host.pending;
    if (!p || !counts(p).all) return;
    if (ws.readOnly) return void (error = RO);
    busy = true;
    error = '';
    const driver = ws.conn.driver;
    try {
      for (const [id, r] of Object.entries(p.rows)) {
        const s = rowSql(driver, p, r);
        if (s) {
          const res = await ws.change(s[0], s[1]);
          if (!res.grid.affected) throw new Error(`A row was not ${r.del ? 'deleted' : 'changed'}: it may have been edited or deleted since it was loaded. Refresh to see it.`);
          applied(p, id, r);
        }
        delete p.rows[id];
      }
      while (p.added.length) {
        const a = p.added[0];
        await ws.change('Inserted row', addedSql(driver, p, a));
        if (p.table === table) grid.rows.push(grid.columns.map((c) => a[c] || null));
        p.added.shift();
      }
      host.pending = null;
      onsaved?.();
    } catch (err) {
      error = errMsg(err);
    } finally {
      busy = false;
    }
  }

  /** Shows a saved row change in the grid (a reload, if any, re-reads it anyway). */
  function applied(p: Pending, id: string, r: RowChange) {
    if (p.table !== table) return;
    const i = grid.rows.findIndex((row) => idOf(p, grid.columns, row) === id);
    if (i < 0) return;
    if (r.del) grid.rows.splice(i, 1);
    else for (const [c, v] of Object.entries(r.set)) if (grid.columns.includes(c)) grid.rows[i][grid.columns.indexOf(c)] = v;
  }

  function gridKey(ev: KeyboardEvent) {
    if (ev.isComposing || !table || ev.target instanceof HTMLInputElement) return;
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && sel >= 0) {
      ev.preventDefault();
      toggleDelete(sel);
    }
  }

  function winKey(ev: KeyboardEvent) {
    if (!mod(ev) || ev.shiftKey || ev.altKey || ev.key.toLowerCase() !== 's' || !table || (!total && !edit) || document.querySelector('dialog[open]')) return;
    ev.preventDefault();
    save();
  }

  function focus(el: HTMLInputElement) {
    el.focus();
    el.select();
  }

  // New result (not more rows appended to this one): clear the selection and scroll back to the top.
  // The unsaved changes stay: they name their rows by key.
  $effect(() => {
    grid;
    untrack(() => {
      edit = long = null;
      error = '';
      if (!grid.rows.length) return;
      sel = -1;
      box?.scrollTo(0, 0);
    });
  });
</script>

<svelte:window oncontextmenucapture={() => (ctx = null)} onkeydown={(ev) => { if (ev.key === 'Escape') ctx = null; winKey(ev); }} onclick={() => (ctx = null)} />

<!-- focusable so Del reaches it once a row is clicked -->
<div class="scroll" class:wait={waiting} bind:this={box} tabindex="-1" role="presentation" onkeydown={gridKey}>
  {#if waiting}
    <!-- an empty table: its column names are on their way, so a placeholder header stands in (no message flash, no blank page) -->
    <div class="skel" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
  {:else if !grid.rows.length && !mine?.added.length && (!names.length || grid.affected)}
    <div class="empty">
      {#if grid.affected && !table}
        <b>{grid.affected} row{grid.affected === 1 ? '' : 's'} affected</b>
      {:else}
        <NoRows /><b>No rows</b><span>{table ? 'This table is empty.' : 'The query returned no rows.'}</span>
      {/if}
    </div>
  {:else}
    <table>
      <thead>
        <tr>
          {#if prefs.rowNumbers}<th class="n"></th>{/if}
          {#each shown as i (i)}<th class:r={right[i]} title={types[names[i]]}>{names[i]}</th>{/each}
          <th class="fill" aria-hidden="true"></th>
        </tr>
      </thead>
      <tbody>
        {#each grid.rows as row, i (i)}
          {@const ch = changeOf(row)}
          <tr class:sel={i === sel} class:edited={!!ch && !ch.del && Object.keys(ch.set).length > 0} class:del={ch?.del} onclick={() => (sel = i)}>
            {#if prefs.rowNumbers}<td class="n">{first + i}</td>{/if}
            {#each shown as j (j)}
              {@const set = !!ch && names[j] in ch.set}
              {@const v = set ? ch!.set[names[j]] : row[j]}
              <td class:nul={v === null} class:r={right[j]} class:changed={set} class:mono={structure && (j === 1 || j === 3)} class:ty-cell={structure && j === 1}
                title={set ? `${v ?? 'NULL'} (was ${row[j] ?? 'NULL'})` : (v ?? undefined)} class:editing={table && edit?.i === i && edit.col === j} ondblclick={() => start(i, j)}
                oncontextmenu={(ev) => openMenu(ev, i, j)}>
                {v ?? general.nullText}
                {#if table && edit?.i === i && edit.col === j}
                  <input {@attach focus} aria-label={grid.columns[j]} bind:value={edit.value} placeholder={edit.isNull ? 'NULL' : ''}
                    readonly={!!blocked} spellcheck="false" autocomplete="off" onkeydown={onkey} onblur={() => keep()}
                    oninput={() => edit && (edit.isNull = false)} />
                {/if}
              </td>
            {/each}
            <td class="fill" aria-hidden="true"></td>
          </tr>
        {/each}
        {#if mine}
          {#each mine.added as a, k (k)}
            <tr class="added">
              {#if prefs.rowNumbers}<td class="n">+</td>{/if}
              {#each shown as j, x (j)}
                <td class="editing" class:r={right[j]}>
                  <input {@attach (el) => { if (x === 0 && k === focusNew) { focus(el); focusNew = -1; } }} aria-label="New row {k + 1}: {names[j]}"
                    bind:value={a[names[j]]} placeholder={hint(names[j])} title={hint(names[j]) || undefined} readonly={busy || ws.readOnly}
                    spellcheck="false" autocomplete="off" onkeydown={(ev) => addedKey(ev, k)} />
                </td>
              {/each}
              <td class="fill" aria-hidden="true"></td>
            </tr>
          {/each}
        {/if}
      </tbody>
    </table>
    {#if !grid.rows.length && !mine?.added.length}<div class="empty"><NoRows /><b>No rows</b><span>{table ? 'This table is empty.' : 'The query returned no rows.'}</span></div>{/if}
  {/if}
</div>

{#if table && edit}
  <div class="bar">
    {#if blocked}
      <span class="msg">{blocked}</span>
    {:else}
      <span class="msg">Enter to keep the change, Esc to cancel. {keyTip('⌘S')} saves all changes</span>
      <!-- mousedown keeps the focus in the cell -->
      <button disabled={edit.isNull} onmousedown={(ev) => ev.preventDefault()} onclick={() => edit && ((edit.value = ''), (edit.isNull = true), keep())}>Set NULL</button>
    {/if}
    <button onmousedown={(ev) => ev.preventDefault()} onclick={() => (edit = null)}>Cancel</button>
  </div>
{:else if table && (total || error)}
  <div class="bar">
    {#if error}
      <span class="msg err sel-text" role="alert">{error}</span>
    {:else if ws.readOnly}
      <span class="msg">{RO}</span>
    {:else}
      <span class="msg"><b class="dot" aria-hidden="true"></b>Unsaved: {summary(cur)}{cur && cur.table !== table ? ` in ${cur.table}` : ''}. {keyTip('⌘S')} to save</span>
    {/if}
    {#if total}
      <button disabled={busy} onclick={discard}>Discard</button>
      {#if !ws.readOnly}<button class="save" disabled={busy} onclick={save}>{busy ? 'Saving…' : 'Save'}</button>{/if}
    {:else}
      <button onclick={() => (error = '')}>OK</button>
    {/if}
  </div>
{/if}

{#if ctx}
  {@const c = ctx}
  {@const row = grid.rows[c.i]}
  {#if row}
    <div class="menu ctx" role="menu" aria-label="Cell actions" style:left="{c.x}px" style:top="{c.y}px">
      <button role="menuitem" onclick={() => copy(valueOf(row, c.j) ?? 'NULL')}><Icon name="copy" size={14} />Copy value</button>
      <button role="menuitem" onclick={() => copy(copyRow(shown.map((j) => valueOf(row, j))))}><Icon name="rows" size={14} />Copy row</button>
      <button role="menuitem" onclick={() => copy(rowJson(row))}><Icon name="code" size={14} />Copy row as JSON</button>
      {#if table}
        <button role="menuitem" disabled={ws.readOnly || busy} title={ws.readOnly ? RO : undefined} onclick={() => start(c.i, c.j)}><Icon name="edit" size={14} />Edit cell</button>
        <button role="menuitem" class="danger" disabled={ws.readOnly || busy} title={ws.readOnly ? RO : undefined} onclick={() => toggleDelete(c.i)}><Icon name="trash" size={14} />{changeOf(row)?.del ? 'Undo delete' : 'Delete row'}</button>
      {/if}
    </div>
  {/if}
{/if}

{#if long && table}
  {@const l = long}
  <EditCellDialog {table} columns={grid.columns} row={l.row} col={l.col} current={l.value} onclose={() => (long = null)}
    onset={(v, k) => setCell(l.row, l.col, v, k)} />
{/if}

<style>
  /* Every row is exactly --row tall (a set height, rule included), so the lines drawn under the table carry the
     row rules on down the empty space below the last row. local: they scroll with the rows. */
  .scroll {
    --row: var(--grid-row, 33px);
    flex: 1; min-height: 0; overflow: auto;
    background: repeating-linear-gradient(to bottom, transparent 0 calc(var(--row) - 1px), var(--border-soft) calc(var(--row) - 1px) var(--row)) local, var(--surface);
  }
  .scroll.wait { background: var(--surface); } /* no row lines while the header is still on its way */
  .skel { display: flex; align-items: center; gap: 40px; height: var(--row); padding: 0 16px; border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--sunken) 55%, var(--surface)); }
  .skel i { width: 72px; height: 8px; border-radius: 999px; background: var(--border); animation: skel 1.1s ease-in-out infinite alternate; }
  .skel i:nth-child(2) { width: 96px; } .skel i:nth-child(3) { width: 60px; } .skel i:nth-child(4) { width: 84px; }
  @keyframes skel { from { opacity: 0.4; } }
  @media (prefers-reduced-motion: reduce) { .skel i { animation: none; } }
  .scroll:has(.empty) { display: flex; flex-direction: column; background: var(--surface); }
  .scroll table { flex: none; }
  .ctx { position: fixed; right: auto; z-index: 50; min-width: 170px; }
  /* the message and picture sit in the middle of the space left under the header */
  .empty { position: sticky; left: 0; flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 24px 16px; text-align: center; color: var(--text-3); font-size: 12.5px; }
  .empty :global(svg) { margin-bottom: 10px; }
  .empty b { font-size: 14px; font-weight: 600; color: var(--text-2); }
  table { border-collapse: separate; border-spacing: 0; min-width: 100%; font-size: 12.5px; }
  th {
    position: sticky; top: 0; z-index: 1;
    height: var(--row); padding: 0 16px; line-height: 16px; text-align: left; white-space: nowrap;
    font-size: 12px; font-weight: 600; color: var(--text-2);
    background: color-mix(in srgb, var(--sunken) 55%, var(--surface)); border-bottom: 1px solid var(--border); border-right: 1px solid var(--border-soft);
  }
  td {
    height: var(--row); padding: 0 16px; line-height: 16px; max-width: 420px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    border-bottom: 1px solid var(--border-soft); border-right: 1px solid var(--border-soft);
    font-size: 13px; font-variant-numeric: tabular-nums;
  }
  :global(html[data-wrap='1']) td:not(.editing) { white-space: normal; overflow-wrap: anywhere; line-height: 18px; padding-top: 7px; padding-bottom: 7px; }
  :global(html[data-mono='1']) td { font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 12px; }
  .r { text-align: right; }
  /* the last, empty column takes the spare width, so the others stay as wide as their values */
  .fill { width: 100%; max-width: none; padding: 0; border-right: 0; }
  td.mono { font-size: 12px; color: var(--text-2); }
  td.ty-cell { color: var(--accent); }
  tbody tr { cursor: default; }
  tbody tr:nth-child(even) td { background: var(--stripe, var(--row-alt)); } /* alternate rows */
  tbody tr:hover td { background: var(--row-hover); }
  tbody tr.sel td { background: var(--row-sel); }
  /* Unsaved changes: edited rows amber (the changed cells stronger), new rows green, rows to delete red and struck through. */
  tbody tr.edited td { background: color-mix(in srgb, var(--changed) 8%, var(--surface)); }
  tbody tr.edited.sel td { background: color-mix(in srgb, var(--changed) 10%, var(--row-sel)); }
  tbody tr td.changed { background: color-mix(in srgb, var(--changed) 22%, var(--surface)); box-shadow: inset 2px 0 var(--changed); }
  tbody tr.del td, tbody tr.del:hover td { background: color-mix(in srgb, var(--danger) 12%, var(--surface)); color: var(--danger); text-decoration: line-through; }
  tbody tr.del.sel td { background: color-mix(in srgb, var(--danger) 20%, var(--surface)); }
  tbody tr.added td { background: color-mix(in srgb, var(--ok) 9%, var(--surface)); }
  tr.added td input { border-color: transparent; background: none; }
  tr.added td input:focus { border-color: var(--accent); background: var(--surface); }
  tr.added td input::placeholder { color: var(--text-3); font-style: italic; }
  .scroll:focus { outline: none; }
  .n { width: 1%; padding: 0 12px; text-align: center; color: var(--text-3); font-size: 12px; }
  .nul { color: var(--text-3); font-style: italic; }
  td.editing { position: relative; }
  td input {
    position: absolute; inset: 0; width: 100%; padding: 0 15px; border: 1px solid var(--accent); outline: none;
    background: var(--surface); color: var(--text); font: inherit; font-style: normal; text-align: inherit;
  }
  .bar { flex: none; display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-top: 1px solid var(--border-soft); background: var(--sunken); font-size: 12.5px; }
  .bar .msg { flex: 1; min-width: 0; max-height: 60px; overflow: auto; color: var(--text-2); white-space: pre-wrap; overflow-wrap: anywhere; }
  .bar button { flex: none; height: 26px; padding: 0 11px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; cursor: pointer; }
  .bar button:disabled { opacity: 0.5; cursor: default; }
  .bar .save { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
  .bar .err { color: var(--danger); }
  .bar .dot { display: inline-block; width: 7px; height: 7px; margin-right: 7px; border-radius: 999px; background: var(--changed); vertical-align: 1px; }
</style>
