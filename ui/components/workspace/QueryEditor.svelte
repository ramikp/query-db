<script lang="ts">
  // A query tab: highlighted editor with line numbers, status bar (cursor, row limit, Run), results, CSV export.
  import { keys, mod } from '../../lib/platform';
  import { ask, save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { offerReveal } from '../../lib/dialog';
  import { api, errMsg, toCsv } from '../../lib/api';
  import { beautify, bindParams, editableTable, paramNames, type ParamFormat, exportName, highlight, shoutKeyword, quoteHint,quoteIdent, statementAt, suggest, type Suggestion } from '../../lib/sql';
  import { fmt, loadTable, ws } from '../../lib/workspace.svelte';
  import { duration, fileName } from '../../lib/kinds';
  import { ai, send } from '../../lib/ai.svelte';
  import { assistant, general, isDangerous } from '../../lib/prefs.svelte';
  import Grid from '../shared/Grid.svelte';
  import Icon from '../icons/Icon.svelte';
  import Modal from '../shared/Modal.svelte';

  import { untrack } from 'svelte';

  const q = $derived(ws.cur!); // only shown while a query tab is active
  const mongo = $derived(ws.mongo); // MongoDB takes JSON commands, run whole

  let editor = $state<HTMLTextAreaElement>();

  // OpenSearch: the method and endpoint live in a bar above the editor, which holds only the JSON payload.
  // A payload that starts with its own request line (older or reopened queries) is run as written.
  const REQ_LINE = /^(GET|POST|PUT|DELETE|HEAD)\s/i;
  const METHODS = ['POST', 'GET', 'PUT', 'DELETE', 'HEAD'];
  const method = $derived((q.req?.trim().split(/\s+/)[0] || 'POST').toUpperCase());
  const path = $derived(q.req?.trim().split(/\s+/).slice(1).join('') ?? '');
  const setReq = (m: string, p: string) => (q.req = `${m} ${p.trim()}`);
  const withReq = (body: string) => (ws.search && !REQ_LINE.test(body.trimStart()) ? `${method} ${path}\n${body}` : body);

  // Editor height: drag the bar under it; remembered, double-click goes back to the default.
  const HKEY = 'querydb.editorHeight', HMIN = 80;
  let codeH = $state(Number(localStorage.getItem(HKEY)) || 0); // 0: default (34vh)
  let codeEl = $state<HTMLElement>();
  let dragH: { y: number; h: number } | null = null;
  const maxH = () => Math.max(HMIN, window.innerHeight - 260); // leave room for the status bar and results
  const setH = (h: number) => (codeH = Math.round(Math.min(maxH(), Math.max(HMIN, h))));
  const saveH = () => (codeH ? localStorage.setItem(HKEY, String(codeH)) : localStorage.removeItem(HKEY));
  function startH(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragH = { y: e.clientY, h: codeEl!.offsetHeight };
  }
  const moveH = (e: PointerEvent) => dragH && setH(dragH.h + e.clientY - dragH.y);
  function endH() {
    if (dragH) saveH();
    dragH = null;
  }
  function keyH(e: KeyboardEvent) {
    const d = e.key === 'ArrowUp' ? -16 : e.key === 'ArrowDown' ? 16 : 0;
    if (!d) return;
    e.preventDefault();
    setH(codeEl!.offsetHeight + d);
    saveH();
  }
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
  // The values dialog for query params; remembered per name until the app closes.
  const lastParams: Record<string, string> = {};
  let ask_ = $state<{ names: string[]; values: Record<string, string>; done: (v: Record<string, string> | null) => void } | null>(null);
  const askParams = (names: string[]) => new Promise<Record<string, string> | null>((done) => (ask_ = { names, values: Object.fromEntries(names.map((n) => [n, lastParams[n] ?? ''])), done }));

  async function sure(s: string) {
    try {
      return await ask(`${s.trim().slice(0, 200)}\n\nThis can change or remove many rows at once. Run it?`, { title: 'Run this statement?', kind: 'warning', okLabel: 'Run' });
    } catch {
      return true; // no dialog available: don't block the query
    }
  }

  async function run() {
    const e = editor;
    let s = e && e.selectionStart !== e.selectionEnd ? q.sql.slice(e.selectionStart, e.selectionEnd)
      : mongo || ws.search || ws.kv || !e ? q.sql
      : statementAt(q.sql, e.selectionStart);
    if (!s.trim() || q.running) return;
    if (ws.search && !REQ_LINE.test(s.trimStart()) && !path) return void (q.err = 'Enter the endpoint above the editor, like api_logs/_search.');
    s = withReq(s);
    if (general.paramsOn && !mongo && !ws.search && !ws.kv) {
      const fmt = general.paramFormat as ParamFormat;
      const names = paramNames(s, fmt, general.paramsInStrings);
      if (names.length) {
        const vals = await askParams(names);
        if (!vals) return;
        s = bindParams(s, fmt, general.paramsInStrings, vals);
      }
    }
    if (general.confirmDanger && !mongo && !ws.search && !ws.kv && isDangerous(s) && !(await sure(s))) return;
    const tab = q; // you may switch tabs while it runs
    tab.running = true;
    tab.run = crypto.randomUUID();
    tab.info = 'Running…';
    const table = mongo || ws.browse ? null : editableTable(ws.conn!.driver, s);
    const ranAt = at;
    try {
      // may change what a diagram shows (over-matching only costs one rebuild)
      if (/\b(create|alter|drop|rename|merge|delete|remove|set)\b/i.test(s)) ws.staleDiagrams();
      const p = await ws.track(api.runQuery(s, limit, tab.run));
      tab.res = p.grid;
      tab.edit = table ? { table, at: ranAt } : undefined;
      tab.err = '';
      const n = p.grid.rows.length;
      if (/\b(create|alter|drop|rename|replace)\b/i.test(s)) for (const o of ws.tabs) if (o.type === 'table' && o.view !== 'data' && o.view !== 'diagram') loadTable(o); // an open structure / DDL shows what it changed
      tab.info = `${n ? (p.total ? `first ${fmt(n)} of ${fmt(p.total)} rows` : `${fmt(n)} rows`) : ws.browse ? 'No rows' : `${fmt(p.grid.affected)} rows affected`} · ${duration(p.ms)}`; // Neo4j reports no counts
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
    if (!e || !general.suggest || mongo || ws.browse || accepting || e.selectionStart !== e.selectionEnd) return void (ac = null);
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

  /** select␣ becomes SELECT␣ as you type, like a real query. Not for MongoDB's JSON. */
  function shout(ev: InputEvent) {
    const e = editor!;
    if (!general.upperKeywords || mongo || ws.search || ws.kv || accepting || ev.isComposing || !['insertText', 'insertLineBreak'].includes(ev.inputType) || e.selectionStart !== e.selectionEnd) return;
    const k = shoutKeyword(e.value, e.selectionStart);
    if (!k) return;
    const caret = e.selectionStart;
    e.setSelectionRange(k.from, k.to);
    accepting = true;
    document.execCommand('insertText', false, k.text); // keeps undo
    accepting = false;
    e.setSelectionRange(caret, caret);
  }

  function onkey(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && mod(ev)) { ev.preventDefault(); closeSuggestions(); run(); return; }
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return closeSuggestions();
    if (ac) {
      const move = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
      const k = general.completeKey;
      if (move) ac.i = (ac.i + move + ac.items.length) % ac.items.length;
      else if (((ev.key === 'Enter' && k !== 'tab') || (ev.key === 'Tab' && k !== 'enter')) && !ev.shiftKey) accept(ac.items[ac.i]);
      else if (ev.key === 'Escape') closeSuggestions();
      else if (ev.key !== 'Tab' && ev.key !== 'Enter') return;
      else closeSuggestions(); // the other key falls through to its normal job
      if (move || ev.key === 'Escape' || (ev.key === 'Enter' && k !== 'tab') || (ev.key === 'Tab' && k !== 'enter')) { ev.preventDefault(); ev.stopPropagation(); return; }
    }
    const e = editor!;
    if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.isComposing) return;
    const type = (text: string) => { accepting = true; document.execCommand('insertText', false, text); accepting = false; }; // keeps undo
    if (ev.key === 'Tab' && !ev.shiftKey && !/\n/.test(e.value.slice(e.selectionStart, e.selectionEnd))) {
      ev.preventDefault();
      type(general.indentTabs ? '\t' : ' '.repeat(general.indentSize));
    } else if (general.autoClose && !mongo && !ws.search && !ws.kv && e.selectionStart === e.selectionEnd) {
      const next = e.value[e.selectionStart], prev = e.value[e.selectionStart - 1] ?? '';
      const close = ({ '(': ')', '[': ']', "'": "'", '"': '"' } as Record<string, string>)[ev.key];
      if (')]\'"'.includes(ev.key) && next === ev.key) { ev.preventDefault(); e.setSelectionRange(e.selectionStart + 1, e.selectionStart + 1); }
      else if (close && !(close === ev.key && /\w/.test(prev))) { ev.preventDefault(); type(ev.key + close); e.setSelectionRange(e.selectionStart - 1, e.selectionStart - 1); }
    }
  }

  /** Reformats the selection if there is one, otherwise the whole editor. ⌘Z undoes it. */
  function tidy() {
    const e = editor!;
    const all = e.selectionStart === e.selectionEnd;
    try {
      const out = beautify(ws.conn!.driver, all ? e.value : e.value.slice(e.selectionStart, e.selectionEnd), { size: general.indentSize, tabs: general.indentTabs });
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

  // The footer's text is "12 rows · 3.9 s": the run time sits on the left, the rows in the middle. Other messages (Stopping…,
  // Exported …) have no time and go in the middle.
  const split = $derived(q.info.match(/^(.*) · (\d+(?:\.\d)? (?:ms|s)|\d+ m \d+ s|\d+ h \d+ m)$/));
  const took = $derived(split ? split[2] : '');
  const count = $derived(split ? split[1] : q.info);

  // Star the query in the tab: it's kept in History's Saved list, per connection, whether or not it was run.
  const saved = $derived(!!q.sql.trim() && ws.hist.isSaved(q.sql.trim()));
  function saveQuery() {
    const sql = q.sql.trim();
    if (!sql) return;
    ws.hist.toggleSave(ws.hist.saved.find((x) => x.sql === sql) ?? { sql, at: 0, ok: true, info: '' });
  }

  /** Saves the result on screen as CSV. */
  async function exportCsv() {
    const grid = q.res;
    if (!grid?.columns.length) return;
    try {
      const path = await saveDialog({ title: 'Export to CSV', defaultPath: `${exportName(q.sql, ws.dbName ?? ws.conn.name)}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (!path) return; // cancelled
      await api.saveText(path, toCsv(grid));
      q.info = `Exported ${grid.rows.length.toLocaleString()} rows to ${fileName(path)}`;
      void offerReveal(path);
    } catch (e) {
      q.info = `Export failed: ${errMsg(e)}`;
    }
  }
</script>

<svelte:window onclick={(ev) => limitWrap?.contains(ev.target as Node) || (limitOpen = false)} onkeydown={(e) => e.key === 'Escape' && (limitOpen = false)} />

{#if ask_}
  <Modal submit="Run" width={420} run={async () => { Object.assign(lastParams, ask_!.values); ask_!.done(ask_!.values); }} onclose={() => { ask_?.done(null); ask_ = null; }}>
    {#snippet title()}Query parameters{/snippet}
    {#each ask_.names as n (n)}
      <label class="pfield"><span class="mono">{n}</span><!-- svelte-ignore a11y_autofocus --><input class="mono" bind:value={ask_.values[n]} placeholder="value, number or NULL" autofocus={n === ask_.names[0]} spellcheck="false" autocomplete="off" /></label>
    {/each}
  </Modal>
{/if}

{#if ws.search}
  <div class="reqbar">
    <select class="method mono" aria-label="HTTP method" value={method} onchange={(e) => setReq(e.currentTarget.value, path)}>
      {#each METHODS as m (m)}<option>{m}</option>{/each}
    </select>
    <input class="path mono" list="os-paths" aria-label="Endpoint" placeholder="my-index/_search" spellcheck="false" autocomplete="off"
      value={path} oninput={(e) => setReq(method, e.currentTarget.value)} onkeydown={(e) => { if (mod(e) && e.key === 'Enter') { e.preventDefault(); run(); } }} />
    <datalist id="os-paths">{#each ws.objs as o (o.name)}<option value="{o.name}/_search"></option>{/each}</datalist>
  </div>
{/if}
<!-- Editor: a transparent textarea over a highlighted copy, with line numbers; the box scrolls both. -->
<div class="code" bind:this={codeEl} style:height={codeH ? `${codeH}px` : null} onscroll={closeSuggestions}>
  <div class="gutter mono" aria-hidden="true">{#each { length: lines } as _, i (i)}<div>{i + 1}</div>{/each}</div>
  <div class="stack">
    <pre class="hl mono" aria-hidden="true">{@html highlight(q.sql)}{'\n'}</pre>
    <textarea
      class="mono"
      bind:this={editor}
      bind:value={q.sql}
      wrap="off"
      spellcheck="false"
      aria-label={mongo ? 'Query (JSON)' : ws.graph ? 'Cypher' : ws.search ? 'Request body (JSON)' : ws.kv ? 'Command' : 'SQL'}
      placeholder={mongo ? '{ "find": "users", "filter": { "plan": "pro" }, "limit": 50 }' : ws.graph ? 'MATCH (n) RETURN n LIMIT 25' : ws.kv ? 'GET mykey\nHGETALL user:1' : ws.search ? '{ "query": { "match_all": {} }, "sort": [{ "time_stamp": "desc" }], "size": 10 }' : 'SELECT * FROM …   (select text to run only that part)'}
      onkeydown={onkey}
      onkeyup={moveCaret}
      onclick={() => { closeSuggestions(); moveCaret(); }}
      oninput={(ev) => { shout(ev as unknown as InputEvent); moveCaret(); complete(); }}
      onblur={closeSuggestions}
      onfocus={moveCaret}
    ></textarea>
  </div>
</div>
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (a focusable separator is a widget) -->
<div class="vresize" role="separator" aria-orientation="horizontal" aria-label="Editor height" tabindex="0" title="Drag to resize, double-click to reset"
  onpointerdown={startH} onpointermove={moveH} onlostpointercapture={endH} ondblclick={() => { codeH = 0; saveH(); }} onkeydown={keyH}></div>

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
  <button class="sbtn icon" class:on={saved} aria-pressed={saved} aria-label={saved ? 'Remove from saved' : 'Save query'} disabled={!q.sql.trim()}
    data-tip={saved ? 'Saved: click to remove' : 'Save this query (see the Saved tab in History)'} data-tip-pos="end" onclick={saveQuery}>
    <Icon name={saved ? 'starSolid' : 'star'} size={15} />
  </button>
  {#if !ws.graph && !ws.search && !ws.kv}<button class="sbtn icon" disabled={!q.sql.trim()} onclick={tidy} aria-label="Beautify" data-tip="Beautify: format the query, or the selection" data-tip-pos="end"><Icon name="wand" size={15} /></button>{/if}
  {#if q.running && stoppable}
    <button class="run stop" onclick={stop} data-tip="Cancel the running query" data-tip-pos="end">
      <Icon name="loader" size={13} stroke={2.4} class="spin" />
      Stop
    </button>
  {:else}
    <button class="run" disabled={q.running} onclick={run} data-tip={keys('Run the statement at the cursor, or the selection  ⌘↵')} data-tip-pos="end">
      <Icon name={q.running ? 'loader' : 'play'} size={q.running ? 13 : 11} stroke={2.4} class={q.running ? 'spin' : ''} />
      {q.running ? 'Running…' : 'Run Current'}
    </button>
  {/if}
</div>

{#if q.err}
  <div class="error" role="alert">
    <div>
      <Icon name="alert" size={28} stroke={1.7} />
      <p class="sel-text">{q.err}</p>
      {#if assistant.on}<button class="btn fix" disabled={ai.busy} onclick={() => send('', 'fix')}><Icon name="sparkles" />Fix with AI</button>{/if}
    </div>
  </div>
{:else if q.res}
  <Grid grid={q.res} table={q.edit?.at === at ? q.edit.table : undefined} host={q} />
{:else}
  <div class="blank">Results appear here</div>
{/if}
<footer data-tips-up>
  <span class="took" data-tip={took ? 'Execution time' : undefined} data-tip-pos="start">{#if took}<Icon name="clock" size={14} />{took}{/if}</span>
  <span class="count">{count}</span>
  <div class="end">
    {#if hasRows}
      <button class="btn" data-tip="Export results as CSV" data-tip-pos="end" onclick={exportCsv}><Icon name="download" />Export CSV</button>
    {/if}
    <!-- rows to bring back: a pill with the number, its menu opens upward -->
    <div class="pager" role="group" aria-label="Rows to bring back">
      <div class="limit menu-wrap" bind:this={limitWrap}>
        <button class="size" aria-haspopup="menu" aria-expanded={limitOpen} aria-label="Rows to bring back: {limitLabel(limit)}" data-tip={limitOpen ? undefined : 'Rows to bring back'} data-tip-pos="end" onclick={() => (limitOpen = !limitOpen)}>
          {limit ? limit.toLocaleString() : 'All'}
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
    </div>
  </div>
</footer>

<style>
  .reqbar { flex: none; display: flex; align-items: center; gap: 8px; padding: 8px 14px; border-bottom: 1px solid var(--border-soft); background: var(--surface); }
  .pfield { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; font-size: 12.5px; }
  .pfield input { height: 32px; padding: 0 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font-size: 13px; }
  .pfield input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .reqbar .method { flex: none; width: 84px; height: 30px; padding: 0 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--sunken); color: var(--accent-text); font-size: 12.5px; font-weight: 600; }
  .reqbar .path { flex: 1; min-width: 0; height: 30px; padding: 0 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--sunken); color: var(--text); font-size: 12.5px; }
  .reqbar .path:focus, .reqbar .method:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  .code { flex: 0 0 auto; display: flex; align-items: flex-start; height: 34vh; min-height: 80px; overflow: auto; background: var(--surface); }
  /* Straddles the border between the editor and the status bar, taking no room of its own. No drawn handle: the cursor
     turns into the resize arrows over it. */
  .vresize { flex: none; position: relative; z-index: 2; height: 10px; margin: -5px 0; cursor: ns-resize; touch-action: none; }
  .vresize:focus-visible { outline: none; }
  .gutter { position: sticky; left: 0; z-index: 1; flex: none; min-width: 44px; min-height: 100%; padding: 14px 10px 14px 0; text-align: right; background: var(--surface); color: var(--text-3); font-size: 13px; line-height: 23px; user-select: none; }
  .stack { position: relative; flex: 1; min-width: 0; min-height: 100%; }
  .hl, .stack textarea { margin: 0; padding: 14px 18px 14px 6px; font-size: var(--editor-fs, 13.5px); line-height: 23px; tab-size: var(--tab-size, 2); white-space: pre; letter-spacing: 0; }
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

  .status { flex: none; display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 8px 0 14px; border-top: 1px solid var(--border-soft); border-bottom: 1px solid var(--border-soft); font-size: 12px; }
  .pos { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; color: var(--text-3); }
  .sbtn {
    display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 9px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; cursor: pointer;
  }
  .sbtn.icon { justify-content: center; flex: none; width: 28px; height: 28px; padding: 0; border-radius: 50%; }
  .sbtn.on :global(svg) { color: #f5a524; }
  .sbtn:disabled { opacity: 0.5; cursor: default; }
  .sbtn:hover:not(:disabled) { border-color: var(--text-3); }
  .sbtn :global(svg) { color: var(--text-3); }
  .run {
    display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 12px 0 11px;
    border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 500; cursor: pointer;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.15);
  }
  .run:hover:not(:disabled) { background: var(--accent-hover); }
  .run.stop, .run.stop:hover { background: var(--danger); }
  .run:disabled { opacity: 0.6; cursor: default; }

  .error { flex: 1; min-height: 0; display: flex; padding: 18px; overflow: auto; text-align: center; }
  .error > div { margin: auto; max-width: 560px; color: var(--danger); } /* margin, not justify-content: a long message stays scrollable */
  .error p { margin: 10px 0 0; font-size: 12.5px; line-height: 1.6; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
  .blank { flex: 1; display: flex; align-items: center; justify-content: center; color: var(--text-3); font-size: 13px; }
  footer { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 12px; height: 44px; flex: none; padding: 0 16px; border-top: 1px solid var(--border-soft); font-size: 12.5px; color: var(--text-2); font-variant-numeric: tabular-nums; }
  .btn {
    display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; cursor: pointer;
  }
  .took { justify-self: start; display: inline-flex; align-items: center; gap: 6px; min-width: 0; white-space: nowrap; }
  .took :global(svg) { flex: none; color: var(--text-3); }
  .count { min-width: 0; max-width: 40vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; color: var(--text-3); }
  .end { justify-self: end; display: flex; align-items: center; gap: 8px; }
  /* The same pill look as the table footer's pager, with just the number. */
  .pager { display: flex; align-items: center; height: 28px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); }
  .pager button { display: grid; place-items: center; width: 28px; height: 100%; padding: 0; border: 0; border-radius: 999px; background: none; color: var(--text-2); cursor: pointer; }
  .pager button:hover:not(:disabled) { background: var(--hover); color: var(--text); }
  .limit { height: 100%; }
  .pager .size {
    width: auto; min-width: 56px; padding: 0 14px; border-radius: 999px;
    color: var(--text); font: inherit; font-size: 12.5px; font-variant-numeric: tabular-nums;
  }
  .pager .size[aria-expanded='true'] { background: var(--hover); }
  /* the menu's own rows keep the shared menu look, not the pager's round buttons */
  .pager .menu button { display: flex; justify-content: space-between; width: 100%; height: 32px; padding: 0 10px; border-radius: 999px; color: var(--text); font-size: 13px; }
  .pager .menu button:hover:not(:disabled) { background: var(--hover); }
  .pager .menu button.on { color: var(--accent-text); font-weight: 500; }
  .limit .menu { top: auto; right: -30px; bottom: calc(100% + 6px); min-width: 160px; }
  .btn:hover { border-color: var(--text-3); }
  .btn.fix { margin-top: 12px; }
</style>
