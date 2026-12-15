<script lang="ts">
  // A query tab: highlighted editor with line numbers, status bar (cursor, row limit, Run), results, CSV export.
  import { keys, mod } from '../../lib/platform';
  import { save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { api, errMsg, toCsv } from '../../lib/api';
  import { beautify, editableTable, highlight, quoteHint,quoteIdent, statementAt, suggest, type Suggestion } from '../../lib/sql';
  import { fmt, ws, stalePages } from '../../lib/workspace.svelte';
  import { fileName } from '../../lib/kinds';
  import { ai, send } from '../../lib/ai.svelte';
  import Grid from '../shared/Grid.svelte';
  import Icon from '../icons/Icon.svelte';

  import { untrack } from 'svelte';

  const q = $derived(ws.cur!); // only shown while a query tab is active
  const mongo = $derived(ws.mongo); // MongoDB takes JSON commands, run whole

  let editor = $state<HTMLTextAreaElement>();
  let caret = $state({ line: 1, col: 1, loc: 0 });
  const lines = $derived(q.sql.split('\n').length);

  // Stop is offered where the server can cancel a query.
  const stoppable = $derived(['postgres', 'mysql'].includes(ws.conn?.driver ?? ''));

  async function stop() {
    const tab = q;
    if (!tab.run) return;
    tab.info = 'Stopping…';
    try {
      await api.cancelQuery(tab.run);
    } catch (e) {
      tab.info = `Stop failed: ${errMsg(e)}`;
    }
  }

  // The database / schema in use: a result can only be edited where it was read from.
  const at = $derived(JSON.stringify([ws.dbName, ws.schemas.current]));

  // The row limit and Export only show beside a result with rows (q.res still holds the old one after an error).
  const hasRows = $derived(!q.err && !!q.res?.rows.length);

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
    const tab = q; // you may switch tabs while it runs
    tab.running = true;
    tab.run = crypto.randomUUID();
    tab.info = 'Running…';
    const table = mongo || ws.graph ? null : editableTable(ws.conn!.driver, s);
    const ranAt = at;
    try {
      // may change what a diagram shows (over-matching only costs one rebuild)
      if (/\b(create|alter|drop|rename|merge|delete|remove|set)\b/i.test(s)) ws.staleDiagrams();
      stalePages(); // any query may change data, so tables are read again
      const p = await ws.track(api.runQuery(s, limit, tab.run).finally(stalePages));
      tab.res = p.grid;
      tab.edit = table ? { table, at: ranAt } : undefined;
      tab.err = '';
      const n = p.grid.rows.length;
      tab.info = `${n ? (p.total ? `first ${fmt(n)} of ${fmt(p.total)} rows` : `${fmt(n)} rows`) : ws.graph ? 'No rows' : `${fmt(p.grid.affected)} rows affected`} · ${p.ms} ms`; // Neo4j reports no counts
      ws.hist.remember(s.trim(), true, tab.info, p.ms);
    } catch (err) {
      tab.err = errMsg(err) + quoteHint(s, errMsg(err));
      tab.info = '';
      ws.hist.remember(s.trim(), false, tab.err.split('\n')[0]);
    } finally {
      tab.running = false;
    }
  }

  function moveCaret() {
    const e = editor;
    if (!e) return;
    const before = e.value.slice(0, e.selectionStart).split('\n');
    caret = { line: before.length, col: before[before.length - 1].length + 1, loc: e.selectionStart };
  }

  // Suggestions while typing (SQL only). Columns are looked up for the tables the query names, and
  // forgotten when the sidebar list is reloaded (refresh, other database or schema).
  const cache = new WeakMap<object, Map<string, Promise<string[]>>>();
  let ac = $state<{ from: number; items: Suggestion[]; i: number; x: number; y: number } | null>(null);
  let accepting = false;
  let asked = 0; // only the latest keystroke's answer is shown

  async function complete() {
    const e = editor, n = ++asked;
    if (!e || mongo || ws.graph || accepting || e.selectionStart !== e.selectionEnd) return void (ac = null);
    const sql = e.value, pos = e.selectionStart, objs = ws.objs;
    const tables = objs.filter((o) => o.kind !== 'function').map((o) => o.name);
    const known = cache.get(objs) ?? new Map<string, Promise<string[]>>();
    cache.set(objs, known);
    const words = new Set(statementAt(sql, pos).toLowerCase().match(/\w+/g));
    const columns: Record<string, string[]> = {};
    await Promise.all(tables.filter((t) => words.has(t.toLowerCase())).map(async (t) => {
      if (!known.has(t)) known.set(t, api.structure(t).then((g) => g.rows.map((r) => r[0] ?? ''), () => []));
      columns[t] = await known.get(t)!;
    }));
    if (n !== asked || e.value !== sql || document.activeElement !== e) return;
    const s = suggest(sql, pos, tables, columns);
    if (!s.items.length) return void (ac = null);
    // Where the word starts on screen: the editor is monospace and doesn't wrap.
    const lines = sql.slice(0, s.from).split('\n');
    const css = getComputedStyle(e);
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = `${css.fontSize} ${css.fontFamily}`;
    const box = e.getBoundingClientRect();
    const x = box.left + parseFloat(css.paddingLeft) + ctx.measureText(lines.at(-1)!.replace(/\t/g, '  ')).width;
    const y = box.top + parseFloat(css.paddingTop) + lines.length * parseFloat(css.lineHeight);
    ac = { ...s, i: 0, x, y };
  }

  const closeSuggestions = () => { asked++; ac = null; };

  function accept(s: Suggestion) {
    const e = editor!;
    const plain = s.kind === 'keyword' || /^[a-z_]\w*$/.test(s.text);
    e.setSelectionRange(ac!.from, e.selectionStart);
    accepting = true;
    document.execCommand('insertText', false, plain ? s.text : quoteIdent(ws.conn!.driver, s.text)); // keeps undo
    accepting = false;
    closeSuggestions();
  }

  function onkey(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && mod(ev)) { ev.preventDefault(); closeSuggestions(); run(); return; }
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return closeSuggestions();
    if (!ac) return;
    const move = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (move) ac.i = (ac.i + move + ac.items.length) % ac.items.length;
    else if ((ev.key === 'Enter' || ev.key === 'Tab') && !ev.shiftKey) accept(ac.items[ac.i]);
    else if (ev.key === 'Escape') closeSuggestions();
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  }

  /** Reformats the selection if there is one, otherwise the whole editor. ⌘Z undoes it. */
  function tidy() {
    const e = editor!;
    const all = e.selectionStart === e.selectionEnd;
    try {
      const out = beautify(ws.conn!.driver, all ? e.value : e.value.slice(e.selectionStart, e.selectionEnd));
      closeSuggestions();
      e.focus();
      if (all) e.select();
      accepting = true; // no suggestions for text we put in
      document.execCommand('insertText', false, out); // keeps undo
    } catch {
      q.info = "Couldn't format this query. Check it for typos.";
    } finally {
      accepting = false;
    }
  }

  /** Saves the result on screen as CSV. */
  async function exportCsv() {
    const grid = q.res;
    if (!grid?.columns.length) return;
    try {
      const path = await saveDialog({ title: 'Export to CSV', defaultPath: `${q.name.replace(/[^\w.-]+/g, '_')}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (!path) return; // cancelled
      await api.saveText(path, toCsv(grid));
      q.info = `Exported ${grid.rows.length.toLocaleString()} rows to ${fileName(path)}`;
    } catch (e) {
      q.info = `Export failed: ${errMsg(e)}`;
    }
  }
</script>

<svelte:window onclick={(ev) => limitWrap?.contains(ev.target as Node) || (limitOpen = false)} onkeydown={(e) => e.key === 'Escape' && (limitOpen = false)} />

<!-- Editor: a transparent textarea over a highlighted copy, with line numbers; the box scrolls both. -->
<div class="code" onscroll={closeSuggestions}>
  <div class="gutter mono" aria-hidden="true">{#each { length: lines } as _, i (i)}<div>{i + 1}</div>{/each}</div>
  <div class="stack">
    <pre class="hl mono" aria-hidden="true">{@html highlight(q.sql)}{'\n'}</pre>
    <textarea
      class="mono"
      bind:this={editor}
      bind:value={q.sql}
      wrap="off"
      spellcheck="false"
      aria-label={mongo ? 'Query (JSON)' : ws.graph ? 'Cypher' : 'SQL'}
      placeholder={mongo ? '{ "find": "users", "filter": { "plan": "pro" }, "limit": 50 }' : ws.graph ? 'MATCH (n) RETURN n LIMIT 25' : 'SELECT * FROM …   (select text to run only that part)'}
      onkeydown={onkey}
      onkeyup={moveCaret}
      onclick={() => { closeSuggestions(); moveCaret(); }}
      oninput={() => { moveCaret(); complete(); }}
      onblur={closeSuggestions}
      onfocus={moveCaret}
    ></textarea>
  </div>
</div>

{#if ac}
  <ul class="ac" role="listbox" aria-label="Suggestions" style:left="{ac.x}px" style:top="{ac.y}px">
    {#each ac.items as s, i (s.kind + s.text)}
      <!-- mousedown keeps the focus in the editor -->
      <li role="option" aria-selected={i === ac.i} onmousedown={(ev) => { ev.preventDefault(); accept(s); }}>
        <span class="mono">{s.text}</span><small>{s.kind}</small>
      </li>
    {/each}
  </ul>
{/if}

<div class="status">
  <span class="pos mono">line {caret.line}, column {caret.col}, location {caret.loc}</span>
  {#if !ws.graph}<button class="sbtn" disabled={!q.sql.trim()} onclick={tidy} title="Format the query, or the selection">Beautify</button>{/if}
  {#if hasRows}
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
  {/if}
  {#if q.running && stoppable}
    <button class="run stop" onclick={stop} title="Cancel the running query">
      <Icon name="loader" size={13} stroke={2.4} class="spin" />
      Stop
    </button>
  {:else}
    <button class="run" disabled={q.running} onclick={run} title="Run the statement at the cursor, or the selection">
      <Icon name={q.running ? 'loader' : 'play'} size={q.running ? 13 : 11} stroke={2.4} class={q.running ? 'spin' : ''} />
      {q.running ? 'Running…' : 'Run Current'}
      <kbd>{keys('⌘↵')}</kbd>
    </button>
  {/if}
</div>

{#if q.err}
  <div class="error" role="alert">
    <div>
      <Icon name="alert" size={28} stroke={1.7} />
      <p class="sel-text">{q.err}</p>
      <button class="btn fix" disabled={ai.busy} onclick={() => send('', 'fix')}><Icon name="sparkles" />Fix with AI</button>
    </div>
  </div>
{:else if q.res}
  <Grid grid={q.res} table={q.edit?.at === at ? q.edit.table : undefined} host={q} />
{:else}
  <div class="blank">Results appear here</div>
{/if}
<footer>
  <span>{q.name}{q.info ? ` · ${q.info}` : ''}</span>
  {#if hasRows}
    <button class="btn" title="Export results as CSV" onclick={exportCsv}><Icon name="download" />Export CSV</button>
  {/if}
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

  .ac { position: fixed; z-index: 30; min-width: 200px; margin: 0; padding: 4px; list-style: none; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); box-shadow: var(--shadow); }
  .ac li { display: flex; align-items: center; justify-content: space-between; gap: 16px; height: 26px; padding: 0 8px; border-radius: 6px; font-size: 12.5px; cursor: pointer; }
  .ac li[aria-selected='true'] { background: var(--accent-soft); color: var(--accent-text); }
  .ac small { color: var(--text-3); font-size: 10.5px; }

  .status { flex: none; display: flex; align-items: center; gap: 8px; height: 44px; padding: 0 10px 0 16px; border-top: 1px solid var(--border-soft); border-bottom: 1px solid var(--border-soft); font-size: 12.5px; }
  .pos { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; color: var(--text-3); }
  .sbtn {
    display: inline-flex; align-items: center; gap: 7px; height: 30px; padding: 0 10px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; cursor: pointer;
  }
  .sbtn:disabled { opacity: 0.5; cursor: default; }
  .sbtn:hover:not(:disabled), .sbtn[aria-expanded='true'] { border-color: var(--text-3); }
  .sbtn :global(svg) { color: var(--text-3); }
  .run {
    display: inline-flex; align-items: center; gap: 8px; height: 30px; padding: 0 12px 0 13px;
    border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 500; cursor: pointer;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.15);
  }
  .run:hover:not(:disabled) { background: var(--accent-hover); }
  .run.stop, .run.stop:hover { background: var(--danger); }
  .run:disabled { opacity: 0.6; cursor: default; }
  kbd { padding: 0 0 0 2px; color: inherit; opacity: 0.8; font: 500 11.5px -apple-system, system-ui, sans-serif; }

  .error { flex: 1; min-height: 0; display: flex; padding: 18px; overflow: auto; text-align: center; }
  .error > div { margin: auto; max-width: 560px; color: var(--danger); } /* margin, not justify-content: a long message stays scrollable */
  .error p { margin: 10px 0 0; font-size: 12.5px; line-height: 1.6; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
  .blank { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--text-3); font-size: 13px; }
  footer { display: flex; align-items: center; gap: 12px; height: 44px; flex: none; padding: 0 16px; border-top: 1px solid var(--border-soft); font-size: 12.5px; color: var(--text-2); font-variant-numeric: tabular-nums; }
  .btn {
    display: inline-flex; align-items: center; gap: 6px; height: 28px; margin-left: auto; padding: 0 10px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; cursor: pointer;
  }
  .btn:hover { border-color: var(--text-3); }
  .btn.fix { margin-top: 12px; }
</style>
