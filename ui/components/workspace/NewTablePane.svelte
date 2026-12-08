<script lang="ts">
  // New table, as a tab, laid out like a table's Structure:
  //   top bar     Name · Primary (the key columns, as chips) · search columns
  //   grid        one row per column, one cell per setting: column_name, data_type, is_nullable, column_default,
  //               is_unique, auto_increment, check, foreign_key. Empty cells show NO / EMPTY / NULL, muted.
  //   footer      Add column · DDL (the CREATE TABLE, highlighted) | Cancel · Create table
  // MongoDB has no grid: a collection is just a name.
  // The form's state lives on the tab (ws.curC), so switching away and back keeps it.
  import { onMount, tick } from 'svelte';
  import { api, errMsg } from '../../lib/api';
  import { createTableSql, defaultChoices, highlight, isPlaceholderName, typeChoices, typeExample, typesFor, type TableColumn } from '../../lib/sql';
  import { RO, ws } from '../../lib/workspace.svelte';
  import Icon from '../icons/Icon.svelte';
  import ChoicePicker from '../shared/ChoicePicker.svelte';

  const t = $derived(ws.curC!); // Workspace remounts this per tab
  const driver = $derived(ws.conn.driver);
  const mongo = $derived(ws.mongo);
  const noun = $derived(ws.noun);

  let search = $state(''); // filters the column rows
  let busy = $state(false);
  let error = $state('');

  const sql = $derived(createTableSql(driver, t.table || `${noun}_name`, t.cols));
  const ready = $derived(!!t.table.trim() && (mongo || t.cols.some((c) => c.name.trim() && c.type.trim())));
  const tables = $derived(ws.objs.filter((o) => o.kind === 'table'));
  const pks = $derived(t.cols.filter((c) => c.pk));
  const keyable = $derived(t.cols.filter((c) => !c.pk && c.name.trim()));
  const shown = $derived(t.cols.map((c, i) => ({ c, i })).filter(({ c }) => !search.trim() || c.name.toLowerCase().includes(search.trim().toLowerCase())));

  // foreign_key choices: every column of every table, loaded the first time the list is opened
  let refCols = $state<Record<string, string[]>>({});
  let refsLoaded = false;
  function loadRefs() {
    if (refsLoaded) return;
    refsLoaded = true;
    for (const o of tables.slice(0, 200)) api.structure(o.name).then((g) => { refCols[o.name] = g.rows.map((r) => r[0] ?? ''); }, () => {});
  }
  const SEP = '\u0001';
  const refValue = (c: TableColumn) => (c.ref ? `${c.ref.table}${SEP}${c.ref.column}` : '');
  function setRef(c: TableColumn, v: string) {
    const [table, column] = v.split(SEP);
    c.ref = v ? { table, column } : undefined;
  }

  // a new tab starts in its name, selected to type over
  let nameBox = $state<HTMLInputElement>();
  onMount(() => { if (isPlaceholderName(t.table)) { nameBox?.focus(); nameBox?.select(); } });

  async function addColumn() {
    t.cols.push(ws.blankColumn(t.cols));
    search = '';
    await tick();
    document.querySelector<HTMLInputElement>(`[aria-label="Column ${t.cols.length} name"]`)?.focus();
  }

  // A key column shows is_nullable NO and the SQL leaves NULL out, so its own setting is kept for when it leaves the key.
  const setKey = (c: TableColumn, on: boolean) => (c.pk = on);

  async function create() {
    if (!ready || busy || ws.readOnly) return;
    busy = true;
    error = '';
    try {
      const name = t.table.trim();
      await ws.change(ws.mongo ? 'Created collection' : 'Created table', createTableSql(driver, name, t.cols));
      await ws.created(name, t.id);
    } catch (e) {
      error = errMsg(e);
    } finally {
      busy = false;
    }
  }

  const selectIfUntitled = (e: FocusEvent & { currentTarget: HTMLInputElement }) => { if (isPlaceholderName(e.currentTarget.value)) e.currentTarget.select(); };
</script>

<header class="top">
  <label class="fld">
    <span>Name</span>
    <input class="mono" bind:this={nameBox} bind:value={t.table} placeholder="{noun}_name" aria-label="{mongo ? 'Collection' : 'Table'} name"
      spellcheck="false" onfocus={selectIfUntitled} onkeydown={(e) => e.key === 'Enter' && create()} />
  </label>
  {#if !mongo}
    <div class="fld primary">
      <span>Primary</span>
      <div class="chips" role="group" aria-label="Primary key columns">
        {#each pks as c (c)}
          <span class="chip mono">{c.name || '?'}<button type="button" onclick={() => setKey(c, false)} aria-label="Remove {c.name} from the primary key"><Icon name="close" size={9} stroke={2.6} /></button></span>
        {/each}
        {#if keyable.length}
          <select class="addkey" value="" onchange={(e) => { const c = keyable[+e.currentTarget.value]; if (c) setKey(c, true); e.currentTarget.value = ''; }} aria-label="Add a column to the primary key">
            <option value="">{pks.length ? '+' : 'none · add'}</option>
            {#each keyable as c, k (c)}<option value={k}>{c.name}</option>{/each}
          </select>
        {/if}
      </div>
    </div>
    <input class="search" bind:value={search} placeholder="Search column name…" aria-label="Search column name" spellcheck="false" />
  {/if}
</header>

{#if mongo}
  <div class="blank"><p>A collection needs only a name. Documents can take any shape.</p></div>
{:else}
  <div class="grid">
    <table>
      <thead>
        <tr>
          <th class="n"></th><th>column_name</th><th>data_type</th><th>is_nullable</th><th>column_default</th>
          <th>is_unique</th><th>auto_increment</th><th>check</th><th>foreign_key</th><th class="fill" aria-hidden="true"></th>
        </tr>
      </thead>
      <tbody>
        {#each shown as { c, i } (c)}
          <tr class:key={c.pk}>
            <td class="n">
              <span class="num">{i + 1}</span>
              <button type="button" class="rm" onclick={() => t.cols.splice(i, 1)} disabled={t.cols.length === 1} aria-label="Remove column {i + 1}" title="Remove column">
                <Icon name="close" size={11} stroke={2.4} />
              </button>
            </td>
            <td class="w-name">
              <input class="mono" bind:value={c.name} placeholder="column_name" aria-label="Column {i + 1} name" spellcheck="false" onfocus={selectIfUntitled} />
              {#if c.pk}<Icon name="lock" size={11} class="pk" />{/if}
            </td>
            <td class="w-type">
              <ChoicePicker groups={typeChoices(driver)} bind:value={c.type} label="Column {i + 1} type" custom="Custom type…"
                placeholder={typeExample(driver)} fallback={typesFor(driver)[0]} cell />
            </td>
            <td class="w-sm">
              <select class="mono" class:dim={!c.nullable} value={c.nullable && !c.pk ? 'YES' : 'NO'} disabled={c.pk}
                onchange={(e) => (c.nullable = e.currentTarget.value === 'YES')} aria-label="Column {i + 1} is nullable">
                <option>YES</option><option>NO</option>
              </select>
            </td>
            <td class="w-dflt">
              <ChoicePicker groups={defaultChoices(driver, c.type)} bind:value={c.dflt} label="Column {i + 1} default" custom="Custom value…"
                placeholder="'pro', 42…" cell />
            </td>
            <td class="w-sm">
              <select class="mono" class:dim={!c.unique || c.pk} value={c.unique && !c.pk ? 'YES' : 'NO'} disabled={c.pk}
                onchange={(e) => (c.unique = e.currentTarget.value === 'YES')} aria-label="Column {i + 1} is unique">
                <option>NO</option><option>YES</option>
              </select>
            </td>
            <td class="w-sm">
              <select class="mono" class:dim={!c.auto} value={c.auto ? 'YES' : 'NO'} onchange={(e) => (c.auto = e.currentTarget.value === 'YES')}
                aria-label="Column {i + 1} auto-increments" title={driver === 'sqlite' ? 'SQLite: only on a single INTEGER primary key' : undefined}>
                <option>NO</option><option>YES</option>
              </select>
            </td>
            <td class="w-check">
              <input class="mono" bind:value={c.check} placeholder="EMPTY" aria-label="Column {i + 1} check" spellcheck="false" />
            </td>
            <td class="w-fk">
              <select class="mono" class:dim={!c.ref} value={refValue(c)} onfocus={loadRefs} onpointerdown={loadRefs}
                onchange={(e) => setRef(c, e.currentTarget.value)} aria-label="Column {i + 1} foreign key">
                <option value="">NULL</option>
                {#if c.ref && !refCols[c.ref.table]?.includes(c.ref.column)}<option value={refValue(c)}>{c.ref.table}({c.ref.column})</option>{/if}
                {#each tables as o (o.name)}
                  {#if refCols[o.name]?.length}
                    <optgroup label={o.name}>
                      {#each refCols[o.name] as rc (rc)}<option value="{o.name}{SEP}{rc}">{o.name}({rc})</option>{/each}
                    </optgroup>
                  {/if}
                {/each}
              </select>
            </td>
            <td class="fill" aria-hidden="true"></td>
          </tr>
        {:else}
          <tr><td class="none" colspan="10">No column matches “{search}”.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}

{#if t.showSql}<pre class="ddl mono sel-text" aria-label="Statement that will run">{#if mongo}{sql}{:else}{@html highlight(sql)}{/if}</pre>{/if}
{#if error}
  <div class="msgbar err" role="alert">{error}</div>
{/if}

<footer>
  <div class="side">
    {#if !mongo}<button type="button" class="btn" onclick={addColumn}><Icon name="plus" size={13} stroke={2.4} />Add column</button>{/if}
    <button type="button" class="btn" class:on={t.showSql} aria-pressed={t.showSql} onclick={() => (t.showSql = !t.showSql)}
      title="{t.showSql ? 'Hide' : 'Show'} the statement that will create the {noun} (DDL: Data Definition Language)">
      <Icon name="code" size={13} />{mongo ? 'Command' : 'DDL'}
    </button>
    {#if !mongo}<span class="info">{t.cols.filter((c) => c.name.trim()).length} columns</span>{/if}
  </div>
  <div class="side">
    <button type="button" class="btn" onclick={() => ws.closeTab(t.id)}>Cancel</button>
    <button type="button" class="btn primary" disabled={!ready || busy || ws.readOnly} onclick={create} title={ws.readOnly ? RO : undefined}>
      {#if busy}<Icon name="loader" size={13} stroke={2.4} class="spin" />{/if}
      {busy ? 'Creating…' : `Create ${noun}`}
    </button>
  </div>
</footer>

<style>
  /* Top bar: Name · Primary · search */
  .top { flex: none; display: flex; align-items: center; gap: 14px; height: 48px; padding: 0 10px 0 8px; border-bottom: 1px solid var(--border); }
  .fld { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12.5px; color: var(--text-2); }
  .fld > span { flex: none; font-weight: 500; }
  .fld > input {
    width: 240px; height: 30px; padding: 0 10px; border: 1px solid var(--border); border-radius: 8px;
    background: var(--sunken); color: var(--text); font-size: 13px; outline: none;
  }
  .fld > input:focus { border-color: var(--accent); background: var(--surface); box-shadow: 0 0 0 3px var(--focus); }
  .primary { flex: 1; }
  .chips {
    flex: 1; min-width: 0; display: flex; align-items: center; gap: 4px; height: 30px; padding: 0 4px; overflow-x: auto; scrollbar-width: none;
    border: 1px solid var(--border); border-radius: 8px; background: var(--sunken);
  }
  .chip { flex: none; display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 4px 0 9px; border-radius: 6px; background: var(--accent-soft); color: var(--accent); font-size: 12px; }
  .chip button { display: grid; place-items: center; width: 16px; height: 16px; padding: 0; border: 0; border-radius: 4px; background: none; color: inherit; cursor: pointer; opacity: 0.7; }
  .chip button:hover { opacity: 1; background: color-mix(in srgb, var(--accent) 15%, transparent); }
  .addkey { flex: none; appearance: none; height: 22px; padding: 0 8px; border: 0; border-radius: 6px; background: none; color: var(--text-3); font: inherit; font-size: 12px; cursor: pointer; }
  .addkey:hover { background: var(--hover); color: var(--text); }
  .search {
    flex: none; width: 230px; height: 30px; padding: 0 12px; border: 1px solid var(--border); border-radius: 999px;
    background: var(--sunken); color: var(--text); font: inherit; font-size: 12.5px; outline: none;
  }
  .search:focus { border-color: var(--accent); background: var(--surface); box-shadow: 0 0 0 3px var(--focus); }

  /* Grid: a spreadsheet; each cell's control fills it and shows an outline inside on focus */
  /* rows are exactly --row tall, so lines drawn under the table carry the row rules down the empty space (as in Grid) */
  .grid {
    --row: 33px; /* as in Grid */
    flex: 1; min-height: 0; overflow: auto;
    background: repeating-linear-gradient(to bottom, transparent 0 calc(var(--row) - 1px), var(--border-soft) calc(var(--row) - 1px) var(--row)) local, var(--surface);
  }
  .fill { border-right: 0; } /* the last, empty column takes the spare width */
  table { border-collapse: separate; border-spacing: 0; width: 100%; font-size: 12.5px; table-layout: fixed; /* the set widths hold; .fill takes the rest */ }
  th {
    position: sticky; top: 0; z-index: 1; height: var(--row); padding: 0 16px; line-height: 16px; text-align: left; white-space: nowrap;
    font-size: 12px; font-weight: 600; color: var(--text-2); /* the data grid's header, exactly */
    background: color-mix(in srgb, var(--sunken) 55%, var(--surface)); border-bottom: 1px solid var(--border); border-right: 1px solid var(--border-soft);
  }
  td { position: relative; height: var(--row); padding: 0; border-bottom: 1px solid var(--border-soft); border-right: 1px solid var(--border-soft); }
  tbody tr:hover td { background: var(--row-hover); }
  tr.key td.n { box-shadow: inset 3px 0 0 var(--accent); }
  .n { width: 44px; text-align: center; color: var(--text-3); font-size: 11.5px; }
  .n .rm { display: none; position: absolute; inset: 0; margin: auto; width: 24px; height: 24px; place-items: center; border: 0; border-radius: 6px; background: none; color: var(--text-3); cursor: pointer; }
  tr:hover .n .num { visibility: hidden; }
  tr:hover .n .rm:not(:disabled) { display: grid; }
  .n .rm:hover { background: var(--hover); color: var(--danger); }
  th:nth-child(2) { width: 160px; } th:nth-child(3) { width: 130px; } th:nth-child(5) { width: 140px; }
  td > :global(.cp.cell) { position: absolute; inset: 0; } /* a dropdown fills its cell and never widens the column */
  th:nth-child(4) { width: 104px; } th:nth-child(6) { width: 96px; } th:nth-child(7) { width: 128px; } th:nth-child(8) { width: 120px; } th:nth-child(9) { width: 150px; }
  td > input, td > select {
    position: absolute; inset: 0; width: 100%; height: 100%; padding: 0 16px; border: 0; border-radius: 0; background: none;
    color: var(--text); font-size: 12.5px; outline: none;
  }
  td > select { appearance: none; cursor: pointer; }
  td > select:disabled { cursor: default; }
  td > input:focus, td > select:focus { box-shadow: inset 0 0 0 2px var(--accent); background: var(--surface); z-index: 1; }
  td > input::placeholder { color: var(--text-3); opacity: 0.8; }
  td > select.dim { color: var(--text-3); }
  .w-name :global(.pk) { position: absolute; right: 8px; top: 50%; translate: 0 -50%; color: var(--accent); pointer-events: none; }
  .none { height: 44px; padding: 0 14px; color: var(--text-3); }

  .blank { flex: 1; display: grid; place-items: center; color: var(--text-3); font-size: 13px; }
  .blank p { margin: 0; }
  .ddl { flex: none; max-height: 34%; margin: 0; padding: 12px 16px; overflow: auto; border-top: 1px solid var(--border-soft); background: var(--sunken); font-size: 12.5px; color: var(--text); white-space: pre-wrap; word-break: break-all; }
  /* the query editor's colours */
  .ddl :global(.kw) { color: var(--kw); }
  .ddl :global(.fn) { color: var(--fn); }
  .ddl :global(.str) { color: var(--str); }
  .ddl :global(.num) { color: var(--accent); }
  .ddl :global(.com) { color: var(--text-3); font-style: italic; }
  .msgbar { flex: none; display: flex; align-items: center; gap: 10px; padding: 7px 14px; border-top: 1px solid var(--border-soft); background: var(--sunken); font-size: 12.5px; color: var(--text-2); }
  .msgbar.err { color: var(--danger); background: color-mix(in srgb, var(--danger) 8%, var(--surface)); white-space: pre-wrap; }

  /* Footer, as in a table tab */
  footer {
    flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 44px; padding: 0 12px 0 10px;
    border-top: 1px solid var(--border-soft); font-size: 12.5px; color: var(--text-2);
  }
  .side { display: flex; align-items: center; gap: 8px; }
  .info { margin-left: 4px; color: var(--text-3); }
  .btn {
    display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; cursor: pointer; white-space: nowrap;
  }
  .btn:hover:not(:disabled) { border-color: var(--text-3); }
  .btn :global(svg) { color: var(--text-3); }
  .btn.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
  .btn.on :global(svg) { color: var(--accent); }
  .btn.primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); font-weight: 500; padding: 0 14px; }
  .btn.primary :global(svg) { color: var(--on-accent); }
  .btn.primary:hover:not(:disabled) { background: var(--accent-hover); }
  .btn:disabled { opacity: 0.5; cursor: default; }

</style>
