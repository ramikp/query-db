<script lang="ts">
  // A query tab: highlighted editor with line numbers, status bar (cursor, row limit, Run), results, CSV export.
  import { keys, mod } from '../../lib/platform';
  import { save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { api, errMsg, toCsv } from '../../lib/api';
  import { highlight, statementAt } from '../../lib/sql';
  import { fmt, ws } from '../../lib/workspace.svelte';
  import Grid from '../shared/Grid.svelte';
  import Icon from '../icons/Icon.svelte';

  import { untrack } from 'svelte';

  const q = $derived(ws.cur!); // only shown while a query tab is active
  const mongo = $derived(ws.mongo); // MongoDB takes JSON commands, run whole

  let editor = $state<HTMLTextAreaElement>();
  let caret = $state({ line: 1, col: 1, loc: 0 });
  const lines = $derived(q.sql.split('\n').length);

  // Row limit, remembered across sessions.
  const LIMITS = [100, 500, 1000, 5000, 0]; // 0 = all
  const stored = +(localStorage.getItem('querydb.limit') ?? '');
  let limit = $state(LIMITS.includes(stored) ? stored : 100);
  let limitOpen = $state(false);
  let limitWrap = $state<HTMLDivElement>();
  $effect(() => localStorage.setItem('querydb.limit', String(limit)));
  const limitLabel = (n: number) => (n ? `${n.toLocaleString()} rows` : 'All rows');

  // Focus on mount and whenever ws.focusTick changes (new query, tab switch, reopened from history).
  $effect(() => {
    ws.focusTick;
    untrack(() => editor?.focus());
  });

  /** Runs the selection if there is one, otherwise the statement at the cursor (MongoDB: the whole JSON). */
  async function run() {
    const e = editor;
    const s = e && e.selectionStart !== e.selectionEnd ? q.sql.slice(e.selectionStart, e.selectionEnd)
      : mongo || !e ? q.sql
      : statementAt(q.sql, e.selectionStart);
    if (!s.trim() || q.running) return;
    q.running = true;
    q.info = 'Running…';
    try {
      const p = await ws.track(api.runQuery(s, limit));
      q.res = p.grid;
      q.err = '';
      const n = p.grid.rows.length;
      q.info = `${n ? (p.total ? `first ${fmt(n)} of ${fmt(p.total)} rows` : `${fmt(n)} rows`) : `${fmt(p.grid.affected)} rows affected`} · ${p.ms} ms`;
      ws.hist.remember(s.trim(), true, q.info, p.ms);
    } catch (err) {
      q.err = errMsg(err);
      q.info = '';
      ws.hist.remember(s.trim(), false, q.err.split('\n')[0]);
    } finally {
      q.running = false;
    }
  }

  function moveCaret() {
    const e = editor;
    if (!e) return;
    const before = e.value.slice(0, e.selectionStart).split('\n');
    caret = { line: before.length, col: before[before.length - 1].length + 1, loc: e.selectionStart };
  }

  /** Saves the result on screen as CSV. */
  async function exportCsv() {
    const grid = q.res;
    if (!grid?.columns.length) return;
    try {
      const path = await saveDialog({ title: 'Export to CSV', defaultPath: `${q.name.replace(/[^\w.-]+/g, '_')}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (!path) return; // cancelled
      await api.saveText(path, toCsv(grid));
      q.info = `Exported ${grid.rows.length.toLocaleString()} rows to ${path.split('/').pop()}`;
    } catch (e) {
      q.info = `Export failed: ${errMsg(e)}`;
    }
  }
</script>

<svelte:window onclick={(ev) => limitWrap?.contains(ev.target as Node) || (limitOpen = false)} onkeydown={(e) => e.key === 'Escape' && (limitOpen = false)} />

<!-- Editor: a transparent textarea over a highlighted copy, with line numbers; the box scrolls both. -->
<div class="code">
  <div class="gutter mono" aria-hidden="true">{#each { length: lines } as _, i (i)}<div>{i + 1}</div>{/each}</div>
  <div class="stack">
    <pre class="hl mono" aria-hidden="true">{@html highlight(q.sql)}{'\n'}</pre>
    <textarea
      class="mono"
      bind:this={editor}
      bind:value={q.sql}
      wrap="off"
      spellcheck="false"
      aria-label={mongo ? 'Query (JSON)' : 'SQL'}
      placeholder={mongo ? '{ "find": "users", "filter": { "plan": "pro" }, "limit": 50 }' : 'SELECT * FROM …   (select text to run only that part)'}
      onkeydown={(ev) => { if (ev.key === 'Enter' && mod(ev)) { ev.preventDefault(); run(); } }}
      onkeyup={moveCaret}
      onclick={moveCaret}
      oninput={moveCaret}
      onfocus={moveCaret}
    ></textarea>
  </div>
</div>

<div class="status">
  <span class="pos mono">line {caret.line}, column {caret.col}, location {caret.loc}</span>
  <div class="menu-wrap" bind:this={limitWrap}>
    <button class="sbtn" aria-haspopup="menu" aria-expanded={limitOpen} title="Rows to bring back" onclick={() => (limitOpen = !limitOpen)}>
      <Icon name="rows" size={13} />
      {limitLabel(limit)}
      <Icon name="chevron" size={12} stroke={2.2} />
    </button>
    {#if limitOpen}
      <div class="menu" role="menu" aria-label="Row limit">
        <div class="menu-title">Rows to bring back</div>
        {#each LIMITS as n (n)}
          <button role="menuitemradio" aria-checked={n === limit} class:on={n === limit} onclick={() => { limit = n; limitOpen = false; }}>
            {limitLabel(n)}
            {#if n === limit}<Icon name="check" stroke={2.4} />{/if}
          </button>
        {/each}
      </div>
    {/if}
  </div>
  <button class="run" disabled={q.running} onclick={run} title="Run the statement at the cursor, or the selection">
    <Icon name={q.running ? 'loader' : 'play'} size={q.running ? 13 : 11} stroke={2.4} class={q.running ? 'spin' : ''} />
    {q.running ? 'Running…' : 'Run Current'}
    <kbd>{keys('⌘↵')}</kbd>
  </button>
</div>

{#if q.err}
  <div class="error sel-text">{q.err}</div>
{:else if q.res}
  <Grid grid={q.res} />
{:else}
  <div class="blank">Results appear here</div>
{/if}
<footer>
  <span>{q.name}{q.info ? ` · ${q.info}` : ''}</span>
  <button class="btn" disabled={!q.res?.columns.length} title="Export results as CSV" onclick={exportCsv}><Icon name="download" />Export CSV</button>
</footer>

<style>
  .code { flex: 0 0 auto; display: flex; align-items: flex-start; height: 34vh; min-height: 120px; overflow: auto; resize: vertical; background: var(--surface); }
  .gutter { position: sticky; left: 0; z-index: 1; flex: none; min-width: 44px; min-height: 100%; padding: 14px 10px 14px 0; text-align: right; background: var(--surface); color: var(--text-3); font-size: 13px; line-height: 23px; user-select: none; }
  .stack { position: relative; flex: 1; min-width: 0; min-height: 100%; }
  .hl, .stack textarea { margin: 0; padding: 14px 18px 14px 6px; font-size: 13.5px; line-height: 23px; tab-size: 2; white-space: pre; letter-spacing: 0; }
  .hl { min-width: 100%; width: max-content; color: var(--text); pointer-events: none; }
  .stack textarea {
    position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; resize: none;
    border: 0; outline: none; background: none; color: transparent; caret-color: var(--text);
  }
  .stack textarea::placeholder { color: var(--text-3); }
  .stack textarea::selection { background: var(--focus); color: transparent; }
  .hl :global(.kw) { color: var(--kw); }
  .hl :global(.fn) { color: var(--fn); }
  .hl :global(.str) { color: var(--str); }
  .hl :global(.num) { color: var(--accent); }
  .hl :global(.com) { color: var(--text-3); font-style: italic; }

  .status { flex: none; display: flex; align-items: center; gap: 8px; height: 44px; padding: 0 10px 0 16px; border-top: 1px solid var(--border-soft); border-bottom: 1px solid var(--border-soft); font-size: 12.5px; }
  .pos { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; color: var(--text-3); }
  .sbtn {
    display: inline-flex; align-items: center; gap: 7px; height: 30px; padding: 0 10px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; cursor: pointer;
  }
  .sbtn:hover, .sbtn[aria-expanded='true'] { border-color: var(--text-3); }
  .sbtn :global(svg) { color: var(--text-3); }
  .run {
    display: inline-flex; align-items: center; gap: 8px; height: 30px; padding: 0 12px 0 13px;
    border: 0; border-radius: 999px; background: var(--accent); color: #fff; font: inherit; font-weight: 500; cursor: pointer;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.15);
  }
  .run:hover:not(:disabled) { background: var(--accent-hover); }
  .run:disabled { opacity: 0.6; cursor: default; }
  kbd { padding: 0 0 0 2px; color: rgba(255, 255, 255, 0.75); font: 500 11.5px -apple-system, system-ui, sans-serif; }

  .error { flex: 1; padding: 18px; font-size: 12.5px; color: var(--danger); white-space: pre-wrap; overflow: auto; }
  .blank { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--text-3); font-size: 13px; }
  footer { display: flex; align-items: center; gap: 12px; height: 44px; flex: none; padding: 0 16px; border-top: 1px solid var(--border-soft); font-size: 12.5px; color: var(--text-2); font-variant-numeric: tabular-nums; }
  .btn {
    display: inline-flex; align-items: center; gap: 6px; height: 28px; margin-left: auto; padding: 0 10px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; cursor: pointer;
  }
  .btn:hover:not(:disabled) { border-color: var(--text-3); }
  .btn:disabled { opacity: 0.5; cursor: default; }
</style>
