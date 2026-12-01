<script lang="ts">
  // An open table tab: its rows / structure / indexes, and the footer to switch view, add rows/columns/indexes, or drop it.
  import { RO, loadMore, loadTable, ws, type View } from '../../lib/workspace.svelte';
  import Grid from '../shared/Grid.svelte';
  import Icon from '../icons/Icon.svelte';
  import AddColumnDialog from './AddColumnDialog.svelte';
  import AddIndexDialog from './AddIndexDialog.svelte';
  import AddRowDialog from './AddRowDialog.svelte';

  const t = $derived(ws.curT!); // only shown while a table tab is active
  const driver = $derived(ws.conn.driver);

  const VIEWS: [View, string][] = [['data', 'Data'], ['structure', 'Structure'], ['indexes', 'Indexes']];
  let adding = $state<'' | 'row' | 'column' | 'index'>('');
  // What the footer's Add button adds in this view, and its label; none on views and Mongo structure.
  const add = $derived<[typeof adding, string] | null>(
    t.kind === 'view' ? null
    : t.view === 'data' ? ['row', ws.mongo ? 'document' : 'row']
    : t.view === 'structure' ? (ws.mongo ? null : ['column', 'column'])
    : ['index', 'index'],
  );

  function setView(v: View) {
    t.view = v;
    loadTable(t);
  }
</script>

{#if t.err}
  <div class="error sel-text">{t.err}</div>
{:else if t.res}
  <Grid grid={t.res} types={t.view === 'data' ? (t.types ?? {}) : {}} structure={t.view === 'structure'} table={t.view === 'data' && t.kind === 'table' && !ws.mongo ? t.name : undefined} onend={() => loadMore(t)} />
{:else}
  <div class="blank"></div>
{/if}

<footer>
  <div class="start">
    <div class="seg" role="group" aria-label="View">
      {#each VIEWS as [v, label] (v)}
        {#if v !== 'indexes' || t.kind !== 'view'}
          <button class:on={t.view === v} aria-pressed={t.view === v} onclick={() => setView(v)}>{label}</button>
        {/if}
      {/each}
    </div>
    {#if add}
      <button class="btn" disabled={ws.readOnly} data-tip={ws.readOnly ? RO : undefined} data-tip-pos="start" onclick={() => (adding = add[0])}><Icon name="plus" size={13} stroke={2.4} />Add {add[1]}</button>
    {/if}
  </div>
  <div class="end">
    {#if t.view === 'structure'}
      <button class="btn danger" disabled={ws.readOnly} data-tip={ws.readOnly ? RO : undefined} data-tip-pos="end" onclick={() => (ws.dropping = { name: t.name, kind: t.kind })}><Icon name="trash" size={13} />Drop {t.kind}</button>
    {/if}
    <span class="info">{t.loadingMore ? 'Loading more…' : t.info}</span>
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
  .error { flex: 1; padding: 18px; font-size: 12.5px; color: var(--danger); white-space: pre-wrap; overflow: auto; }
  .blank { flex: 1; }
  footer {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 44px; flex: none; padding: 0 12px 0 10px;
    border-top: 1px solid var(--border-soft); font-size: 12.5px; color: var(--text-2); font-variant-numeric: tabular-nums;
  }
  .start { flex: none; display: flex; align-items: center; gap: 8px; }
  .end { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .info { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .btn {
    display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; cursor: pointer;
  }
  .btn:hover:not(:disabled) { border-color: var(--text-3); }
  .btn:disabled { opacity: 0.5; cursor: default; }
  .btn.danger { color: var(--danger); }
  .btn.danger:hover:not(:disabled) { border-color: var(--danger); }
</style>
