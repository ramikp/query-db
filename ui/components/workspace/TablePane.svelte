<script lang="ts">
  // An open table tab: its rows / structure / indexes, and the footer to switch view, add rows/columns/indexes, or drop it.
  import { PAGE_SIZES, hiddenColumns, prefs, setHiddenColumns, setPageSize, toggleRowNumbers } from '../../lib/prefs.svelte';
  import { RO, goToPage, loadTable, ws, type View } from '../../lib/workspace.svelte';
  import Grid from '../shared/Grid.svelte';
  import Loader from '../shared/Loader.svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/icons';
  import AddColumnDialog from './AddColumnDialog.svelte';
  import AddIndexDialog from './AddIndexDialog.svelte';
  import AddRowDialog from './AddRowDialog.svelte';
  import TableDiagram from './TableDiagram.svelte';

  const t = $derived(ws.curT!); // only shown while a table tab is active
  const driver = $derived(ws.conn.driver);
  // What's being fetched, for the loader. The diagram view has its own.
  const step = $derived(
    t.info !== 'Loading…' ? ''
    : t.view === 'structure' ? 'Reading structure…'
    : t.view === 'indexes' ? 'Reading indexes…'
    : `Fetching ${ws.mongo ? 'documents' : t.kind === 'label' ? 'nodes' : t.kind === 'relationship' ? 'relationships' : 'rows'}…`,
  );

  const VIEWS: [View, string, IconName][] = [
    ['data', 'Data', 'table'], ['structure', 'Structure', 'columns'], ['indexes', 'Indexes', 'key'], ['diagram', 'Diagram', 'relation'],
  ];
  let adding = $state<'' | 'row' | 'column' | 'index'>('');
  // What the footer's Add button adds in this view, and its label; none on views and Mongo structure.
  const add = $derived<[typeof adding, string] | null>(
    t.kind === 'view' || ws.graph ? null
    : t.view === 'data' ? ['row', ws.mongo ? 'document' : 'row']
    : t.view === 'structure' ? (ws.mongo ? null : ['column', 'column'])
    : t.view === 'indexes' ? ['index', 'index']
    : null,
  );

  // Data view of a SQL table: new rows are typed into the grid; MongoDB documents keep the dialog (any JSON shape).
  const inline = $derived(t.view === 'data' && t.kind === 'table' && !ws.mongo); // Neo4j kinds are never 'table'
  let addingInline = $state(false);
  function addClicked() {
    if (add?.[0] === 'row' && inline) addingInline = true;
    else if (add) adding = add[0];
  }

  // Columns menu: hide any column of the Data view, remembered per table
  const hidden = $derived(t.view === 'data' ? hiddenColumns(ws.conn.id, t.name) : []);
  const allCols = $derived(t.view === 'data' ? (t.res?.columns ?? []) : []);
  let colsOpen = $state(false);
  function toggleCol(c: string) {
    setHiddenColumns(ws.conn.id, t.name, hidden.includes(c) ? hidden.filter((h) => h !== c) : [...hidden, c]);
  }
  let sizeOpen = $state(false); // the rows-per-page menu
  // A footer menu (it opens upward): closes on a click anywhere else, or Esc.
  const menu = (close: () => void) => (el: HTMLElement) => {
    const down = (e: PointerEvent) => { if (!el.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key); };
  };

  function setView(v: View) {
    addingInline = colsOpen = sizeOpen = false;
    t.view = v;
    loadTable(t);
  }
</script>

<div class="body">
  {#if t.view === 'diagram'}
    <TableDiagram table={t.name} seq={t.seq} />
  {:else if t.err}
    <div class="error sel-text">{t.err}</div>
  {:else if t.res}
    <Grid grid={t.res} types={t.view === 'data' ? (t.types ?? {}) : {}} structure={t.view === 'structure'} table={inline ? t.name : undefined}
      first={t.view === 'data' ? t.page * prefs.pageSize + 1 : 1} {hidden} bind:adding={addingInline} host={t} onsaved={() => loadTable(t)} />
  {:else}
    <div class="blank"></div>
  {/if}
  {#if step}<Loader {step} later />{/if}
</div>

<footer data-tips-up>
  <div class="start">
    <button class="btn num" class:on={prefs.rowNumbers} aria-pressed={prefs.rowNumbers} aria-label="Row numbers"
        data-tip="{prefs.rowNumbers ? 'Hide' : 'Show'} row numbers" data-tip-pos="start" onclick={toggleRowNumbers}>#</button>
    <div class="seg views" role="group" aria-label="View">
      {#each VIEWS as [v, label, icon] (v)}
        {#if (v !== 'indexes' || t.kind !== 'view') && (v !== 'diagram' || !(ws.mongo || t.kind === 'relationship'))}
          <button class:on={t.view === v} aria-pressed={t.view === v} aria-label={label} data-tip={label} onclick={() => setView(v)}>
            <Icon name={icon} size={15} /><span>{label}</span>
          </button>
        {/if}
      {/each}
    </div>
    {#if add}
      <button class="btn" data-tip={ws.readOnly ? RO : undefined} data-tip-pos="start" disabled={ws.readOnly || addingInline} onclick={addClicked}><Icon name="plus" size={13} stroke={2.4} />Add {add[1]}</button>
    {/if}
  </div>
  <span class="info">{t.info}</span>
  <div class="end">
    {#if t.view === 'structure' && !ws.graph}
      <button class="btn danger" disabled={ws.readOnly} data-tip={ws.readOnly ? RO : undefined} data-tip-pos="end" onclick={() => (ws.dropping = { name: t.name, kind: t.kind })}><Icon name="trash" size={13} />Drop {t.kind}</button>
    {/if}
    {#if t.view === 'data' && allCols.length}
      <div class="colmenu" {@attach (el) => (colsOpen ? menu(() => (colsOpen = false))(el) : undefined)}>
        <button class="btn" class:on={hidden.length > 0} aria-expanded={colsOpen} aria-haspopup="true" onclick={() => (colsOpen = !colsOpen)}>
          <Icon name="eye" size={13} />Columns{#if hidden.length}<span class="badge">{hidden.length} hidden</span>{/if}
        </button>
        {#if colsOpen}
          <div class="pop" role="group" aria-label="Shown columns">
            {#each allCols as c (c)}
              <label class="opt"><input type="checkbox" checked={!hidden.includes(c)} onchange={() => toggleCol(c)} /><span class="ellipsis">{c}</span></label>
            {/each}
            <div class="popfoot">
              <button disabled={!hidden.length} onclick={() => setHiddenColumns(ws.conn.id, t.name, [])}>Show all</button>
            </div>
          </div>
        {/if}
      </div>
    {/if}
    {#if t.view === 'data'}
      <!-- pager: previous page · rows per page · next page -->
      <div class="pager" role="group" aria-label="Pages">
        <button disabled={t.page === 0 || addingInline} onclick={() => goToPage(t, t.page - 1)} aria-label="Previous page" data-tip="Previous page" data-tip-pos="end">
          <Icon name="chevron" size={13} stroke={2.4} class="left" />
        </button>
        <div class="sizemenu" {@attach (el) => (sizeOpen ? menu(() => (sizeOpen = false))(el) : undefined)}>
          <button class="size" aria-label="Rows per page: {prefs.pageSize}" aria-expanded={sizeOpen} aria-haspopup="listbox" disabled={addingInline}
            data-tip={sizeOpen ? undefined : 'Rows per page'} data-tip-pos="end" onclick={() => (sizeOpen = !sizeOpen)}>{prefs.pageSize}</button>
          {#if sizeOpen}
            <div class="pop sizes" role="listbox" aria-label="Rows per page">
              {#each PAGE_SIZES as n (n)}
                <button role="option" aria-selected={n === prefs.pageSize} class:on={n === prefs.pageSize}
                  onclick={() => { sizeOpen = false; if (n !== prefs.pageSize) { setPageSize(n); goToPage(t, 0); } }}>{n} rows</button>
              {/each}
            </div>
          {/if}
        </div>
        <button disabled={!t.more || addingInline} onclick={() => goToPage(t, t.page + 1)} aria-label="Next page" data-tip="Next page" data-tip-pos="end">
          <Icon name="chevron" size={13} stroke={2.4} class="right" />
        </button>
      </div>
    {/if}
  </div>
</footer>

{#if adding === 'index'}
  <AddIndexDialog {driver} table={t.name} onclose={() => (adding = '')} ondone={() => loadTable(t)} />
{:else if adding === 'row'}
  <AddRowDialog {driver} table={t.name} onclose={() => (adding = '')} ondone={() => loadTable(t)} />
{:else if adding === 'column'}
  <AddColumnDialog {driver} table={t.name} onclose={() => (adding = '')} ondone={() => { t.types = null; loadTable(t); }} />
{/if}

<style>
  .body { position: relative; isolation: isolate; flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .error { flex: 1; padding: 18px; font-size: 12.5px; color: var(--danger); white-space: pre-wrap; overflow: auto; }
  .blank { flex: 1; }
  footer {
    container-type: inline-size;
    display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 44px; flex: none; padding: 0 12px 0 10px;
    border-top: 1px solid var(--border-soft); font-size: 12.5px; color: var(--text-2); font-variant-numeric: tabular-nums;
  }
  .start { flex: none; display: flex; align-items: center; gap: 8px; }
  .end { flex: 1 1 0; display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
  .start { flex: 1 1 0; } /* both sides share the leftover width, so the count sits in the middle */
  .info { flex: 0 1 auto; min-width: 0; max-width: 40%; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--text-3); }
  .pager { display: flex; align-items: center; height: 28px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); }
  .pager button { display: grid; place-items: center; width: 28px; height: 100%; padding: 0; border: 0; border-radius: 999px; background: none; color: var(--text-2); cursor: pointer; }
  .pager button:hover:not(:disabled) { background: var(--hover); color: var(--text); }
  .pager button:disabled { color: var(--text-3); opacity: 0.45; cursor: default; }
  .pager :global(.left) { transform: rotate(90deg); }
  .pager :global(.right) { transform: rotate(-90deg); }
  .sizemenu { position: relative; height: 100%; }
  .pager .size {
    width: 52px; border-radius: 0; border-left: 1px solid var(--border-soft); border-right: 1px solid var(--border-soft);
    color: var(--text); font: inherit; font-size: 12.5px; font-variant-numeric: tabular-nums;
  }
  .pager .size[aria-expanded='true'] { background: var(--hover); }
  .pop.sizes { width: 128px; right: -30px; padding: 4px; }
  .pop.sizes button {
    display: flex; align-items: center; width: 100%; height: 30px; padding: 0 10px; border: 0; border-radius: 7px; background: none;
    color: var(--text); font: inherit; font-size: 12.5px; font-variant-numeric: tabular-nums; text-align: left; cursor: pointer;
  }
  .pop.sizes button:hover { background: var(--hover); }
  .pop.sizes button.on { color: var(--accent); font-weight: 600; }
  .btn {
    display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; white-space: nowrap; cursor: pointer;
  }
  .btn:hover:not(:disabled) { border-color: var(--text-3); }
  .btn:disabled { opacity: 0.5; cursor: default; }
  .colmenu { position: relative; }
  .btn.on { border-color: var(--accent); color: var(--accent); }
  .btn.on :global(svg) { color: var(--accent); }
  .badge { margin-left: 2px; padding: 1px 6px; border-radius: 999px; background: var(--accent-soft); font-size: 11px; }
  .pop {
    position: absolute; right: 0; bottom: calc(100% + 6px); z-index: 20; width: 220px; max-height: 340px; overflow: auto; padding: 6px;
    border: 1px solid var(--border); border-radius: 12px; background: var(--surface); box-shadow: 0 12px 32px -12px rgba(0, 0, 0, 0.3);
  }
  .opt { display: flex; align-items: center; gap: 9px; height: 30px; padding: 0 8px; border-radius: 7px; font-size: 12.5px; color: var(--text); cursor: pointer; }
  .opt:hover { background: var(--hover); }
  .opt input { flex: none; margin: 0; accent-color: var(--accent); }
  .popfoot { display: flex; justify-content: flex-end; margin-top: 4px; padding: 6px 2px 0; border-top: 1px solid var(--border-soft); }
  .popfoot button { height: 26px; padding: 0 10px; border: 0; border-radius: 999px; background: none; color: var(--accent); font: inherit; font-size: 12px; cursor: pointer; }
  .popfoot button:disabled { color: var(--text-3); cursor: default; }
  .popfoot button:hover:not(:disabled) { background: var(--accent-soft); }
  .btn.num { justify-content: center; width: 28px; padding: 0; color: var(--text-3); font-weight: 600; }
  .btn.num.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
  .btn.danger { color: var(--danger); }
  .btn.danger:hover:not(:disabled) { border-color: var(--danger); }
  /* View switcher: words while they fit; in a narrow footer, icons, with the word as a tooltip. */
  .views button > :global(svg) { display: none; }
  .views button[data-tip]::after { content: none; }
  @container (max-width: 800px) {
    .views button { display: grid; place-items: center; width: 32px; padding: 0; }
    .views button > :global(svg) { display: block; }
    .views button > span { display: none; }
    .views button[data-tip]:hover::after, .views button[data-tip]:focus-visible::after { content: attr(data-tip); }
  }
</style>
