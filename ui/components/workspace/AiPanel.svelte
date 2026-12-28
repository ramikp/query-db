<script lang="ts">
  // The AI panel, docked like History: saved conversations, asking in plain words, and explain / optimize / fix
  // for the current query. Queries in replies go to the editor, or run here when you press Run.
  import { ai, chats, deleteChat, files, openChat, prepare, resetAll, saveSettings, selectChat, send, useServer, stopRun, target, togglePin, type Action } from '../../lib/ai.svelte';
  import { untrack } from 'svelte';
  import { newest, type Chat, type Step } from '../../lib/ai-chats';
  import { canRun, format, parts } from '../../lib/ai';
  import { save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { offerReveal } from '../../lib/dialog';
  import { api, errMsg, toCsv, type Page } from '../../lib/api';
  import { fileName, isFile } from '../../lib/kinds';
  import { exportName, highlight } from '../../lib/sql';
  import { ws } from '../../lib/workspace.svelte';
  import { storeError } from '../../lib/store';
  import Icon from '../icons/Icon.svelte';
  import Modal from '../shared/Modal.svelte';
  import Picker from '../shared/Picker.svelte';
  import ProviderLogo from '../shared/ProviderLogo.svelte';
  import { isLocal, SERVERS } from '../../lib/ai-servers';
  import { openSettings } from '../../lib/settings.svelte';


  const chat = $derived(openChat());
  // Saved conversations: the pinned ones, then the rest, newest first.
  const groups = $derived.by(() => {
    const all = newest(chats());
    return [
      { name: 'Pinned', items: all.filter((c) => c.pinned) },
      { name: 'Recents', items: all.filter((c) => !c.pinned) },
    ].filter((g) => g.items.length);
  });
  const count = $derived(ws.objs.filter((o) => o.kind !== 'function').length);
  const local = $derived(isLocal(ai.url));
  const sql = $derived(target());
  const suggestions = $derived.by(() => {
    const [a, b] = ws.objs.filter((o) => o.kind !== 'function').map((o) => o.name);
    return [
      'Summarize what this database stores',
      a && b ? `How are ${a} and ${b} related?` : 'How are the tables related?',
      a ? `Show the 10 newest records in ${a}` : 'Write a query for the 10 newest records',
    ];
  });
  const saved = (u: string) => ai.servers.find((s) => s.url === u.trim());

  let draft = $state('');
  let listing = $state(false); // the conversation list instead of the messages
  let models = $state<string[]>([]); // the current server's models, asked when the picker is first used
  let modelsFor = '';
  async function loadModels() {
    if (modelsFor === ai.url) return;
    modelsFor = ai.url;
    try { models = await api.aiModels(ai.url, ''); } catch { modelsFor = ''; } // ponytail: no retry UI, focus again retries
  }
  let ctx = $state(false); // the Add context popover
  let ctxQ = $state(''); // the context search
  const tables = $derived(ws.objs.filter((o) => o.kind !== 'function').map((o) => o.name));
  let agents = $state(false); // the Agents popover
  $effect(() => { if (ai.busy) ctx = agents = false; }); // no changing the context or starting an agent mid-run
  const AGENTS = [{ name: 'Data quality checker', note: 'Looks for empty values, duplicates, broken links and odd values. Type a goal first, or run it as is.', run: () => check() }];
  function togglePin2(t: string) {
    ai.pinned = ai.pinned.includes(t) ? ai.pinned.filter((x) => x !== t) : [...ai.pinned, t];
  }
  function outside(e: MouseEvent) {
    if (!(e.target as Element).closest('.pop, .tool')) ctx = agents = false; // a provider or model picker opening closes them
  }
  const providerName = (u: string) => saved(u)?.name || SERVERS.find((v) => v.url === u)?.name || u.replace(/^\w+:\/\/([^/]+).*/, '$1');
  function switchProvider(u: string) {
    useServer(u);
    models = []; modelsFor = '';
  }
  function switchModel(m: string) {
    void saveSettings(ai.url, m, '', ai.rows, saved(ai.url)?.name);
  }
  let copied = $state('');
  // Results of queries run from a reply, by query text. `sure`: a write is waiting for a second click.
  let runs = $state<Record<string, { busy?: boolean; sure?: boolean; err?: string; note?: string; page?: Page }>>({});
  const READS = /^\s*(select|with|show|explain|describe|desc|pragma|values)\b/i; // ponytail: a guess; the core's read-only lock is the real guard
  // Replies from before tool calling have no list of files, so an "export / download" question is how we tell. The CSV
  // itself waits in memory (ai.svelte.ts) until you press Download.
  const WANTS_FILE = /\b(export|download|csv)\b/i;
  async function download(text: string) {
    const f = files[text];
    if (!f?.csv) return;
    try {
      const path = await saveDialog({ title: 'Save CSV', defaultPath: `${exportName(text, ws.dbName ?? ws.conn.name)}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (!path) return;
      await api.saveText(path, f.csv);
      f.saved = fileName(path);
      void offerReveal(path);
      f.err = '';
    } catch (e) {
      f.err = `Save failed: ${errMsg(e)}`;
    }
  }
  // Saves every row of the query, not just the 100 shown, so it runs again without a limit.
  async function exportCsv(text: string) {
    const r = runs[text];
    if (!r || r.busy) return;
    try {
      const path = await saveDialog({ title: 'Export to CSV', defaultPath: `${exportName(text, ws.dbName ?? ws.conn.name)}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (!path) return;
      r.busy = true;
      const { grid } = await api.runQuery(text, 0);
      await api.saveText(path, toCsv(grid));
      r.note = `Exported ${grid.rows.length.toLocaleString()} rows to ${fileName(path)}`;
      void offerReveal(path);
    } catch (e) {
      r.err = `Export failed: ${errMsg(e)}`;
    }
    r.busy = false;
  }
  async function exec(text: string) {
    runs[text] ??= {};
    const r = runs[text]; // the reactive proxy; `??=` itself yields the raw object
    if (r.busy) return;
    if (!READS.test(text) && !r.sure) { r.sure = true; return; }
    r.busy = true; r.sure = false; r.err = r.note = ''; // the old table stays up while it reloads
    const hist = ws.hist; // the connection it ran on
    try {
      r.page = await api.runQuery(text, 100);
      const n = r.page.grid.affected;
      hist.remember(text, true, n ? `${n} row${n === 1 ? '' : 's'} affected` : 'Done', r.page.ms, 'Assistant');
    } catch (e) {
      r.err = errMsg(e);
      hist.remember(text, false, r.err.split('\n')[0], undefined, 'Assistant');
    }
    r.busy = false;
  }
  let deleting = $state<Chat | null>(null); // waiting for the confirmation
  let list = $state<HTMLDivElement>();
  let box = $state<HTMLTextAreaElement>();

  $effect(() => {
    chat?.msgs.length;
    ai.busy;
    ai.err;
    if (!listing) list?.scrollTo(0, list.scrollHeight);
  });

  // One request answers, so what the model is doing can't be seen: after the real steps, these move on by time
  // and stay on the last.
  const WAITING = ['Thinking', 'Matching your question to the tables', 'Selecting columns', 'Writing the answer'];
  let phase = $state(0);
  $effect(() => {
    phase = 0;
    if (!ai.busy) return;
    const timer = setInterval(() => (phase = Math.min(phase + 1, WAITING.length - 1)), 2500);
    return () => clearInterval(timer);
  });

  // A question sent from outside the panel (Fix with AI) must not land behind settings or the list.
  $effect(() => { if (ai.busy) listing = false; });

  // The question box grows with its text.
  $effect(() => {
    draft;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 160)}px`;
  });

  function open(id: string) {
    selectChat(id);
    listing = false;
    box?.focus();
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = text;
    setTimeout(() => (copied = ''), 1500);
  }

  // The agent takes what's typed as its goal; with an empty box it uses its own.
  async function check() {
    const goal = draft;
    listing = false;
    draft = '';
    if (!(await send(goal, undefined, 'data-quality'))) draft = goal;
  }

  async function submit(text = draft) {
    if (ai.busy || !text.trim()) return;
    listing = false;
    draft = '';
    if (!(await send(text))) draft = text;
  }

  function onkey(ev: KeyboardEvent) {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); submit(); }
  }
</script>

<!-- How a reply was made. `ms` unset: still working, so it's open and its last step is running. -->
{#snippet activity(steps: Step[], ms?: number)}
  <details class="work" open={ms === undefined}>
    <summary><span class="turn"><Icon name="chevron" size={12} stroke={2.2} /></span>{ms === undefined ? 'Working…' : `Worked for ${(ms / 1000).toFixed(1)}s`}</summary>
    <ul role={ms === undefined ? 'status' : undefined}>
      {#each steps as step, i (i)}
        {@const running = ms === undefined && i === steps.length - 1}
        <li class:running>
          {#if step.detail}
            <details>
              <summary><Icon name="check" size={12} stroke={2.2} /><span>{step.label}</span><span class="turn"><Icon name="chevron" size={11} stroke={2.2} /></span></summary>
              <p class="sel-text">{step.detail}</p>
            </details>
          {:else}
            <div>
              <Icon name={running ? 'loader' : 'check'} size={12} stroke={2.2} class={running ? 'spin' : ''} />
              <span>{step.label === 'Thinking' ? WAITING[phase] : step.label}{running ? '…' : ''}</span>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </details>
{/snippet}

<!-- A CSV the assistant made: the file waits in memory, Download saves it. -->
{#snippet fileCard(text: string)}
  {@const f = files[text]}
  <div class="file" {@attach () => void prepare(text)}>
    <Icon name="download" size={16} />
    <span class="mono ellipsis">{exportName(text, ws.dbName ?? ws.conn.name)}.csv<small>{f?.err ? f.err : f?.busy || !f ? 'Preparing…' : `${f.rows?.toLocaleString()} row${f.rows === 1 ? '' : 's'}${f.saved ? ` · saved as ${f.saved}` : ''}`}</small></span>
    <button class="text" disabled={!f?.csv} onclick={() => download(text)}><Icon name={f?.busy || !f ? 'loader' : 'download'} size={12} class={f?.busy || !f ? 'spin' : ''} />Download</button>
  </div>
  <details class="sqlview"><summary>Query</summary><pre class="mono sel-text">{@html highlight(text)}</pre></details>
{/snippet}

{#snippet conversations()}
  {#each groups as g (g.name)}
    <details class="group" open>
      <summary>{g.name}<span class="turn"><Icon name="chevron" size={12} stroke={2.2} /></span></summary>
      {#each g.items as c (c.id)}
        <div class="row" class:on={c.id === chat?.id}>
          <button class="item ellipsis" disabled={ai.busy} aria-current={c.id === chat?.id} title={c.title} onclick={() => open(c.id)}>{c.title}</button>
          <button class="act" disabled={ai.busy} aria-pressed={!!c.pinned} onclick={() => togglePin(c.id)} aria-label="{c.pinned ? 'Unpin' : 'Pin'} conversation: {c.title}"><Icon name={c.pinned ? 'pinned' : 'pin'} size={14} /></button>
          <button class="act" disabled={ai.busy} onclick={() => (deleting = c)} aria-label="Delete conversation: {c.title}"><Icon name="trash" size={14} /></button>
        </div>
      {/each}
    </details>
  {:else}
    <p class="empty">No saved conversations for this connection yet.</p>
  {/each}
{/snippet}

<svelte:window onclick={outside} onkeydown={(e) => e.key === 'Escape' && (ctx = agents = false)} />
<aside id="ai-panel" class="panel" class:full={ai.full} aria-label="AI Agent">
  {#if ai.full && ai.model}
    <nav class="side" aria-label="Conversations">
      <button class="new" disabled={ai.busy} onclick={() => open('')}><Icon name="plus" />New conversation</button>
      <div>{@render conversations()}</div>
    </nav>
  {/if}
  <div class="main">
  <div class="head">
    {#if !ai.full && ai.model}<button class="icon" class:on={listing} aria-pressed={listing} onclick={() => (listing = !listing)} aria-label="Conversations" data-tip="Conversations" data-tip-pos="start"><Icon name="history" /></button>{/if}
    <b class="ellipsis">{!ai.model ? 'AI Agent' : listing && !ai.full ? 'Conversations' : (chat?.title ?? 'New conversation')}</b>
    {#if !ai.full && ai.model}<button class="icon" disabled={ai.busy} onclick={() => open('')} aria-label="New conversation" data-tip="New conversation" data-tip-pos="end"><Icon name="plus" /></button>{/if}
    <button class="icon" onclick={() => openSettings('assistant')} aria-label="AI settings" data-tip="Settings" data-tip-pos="end"><Icon name="settings" /></button>
    <button class="icon" aria-pressed={ai.full} onclick={() => (ai.full = !ai.full)} aria-label="Full screen" data-tip={ai.full ? 'Exit full screen' : 'Full screen'} data-tip-pos="end"><Icon name={ai.full ? 'shrink' : 'expand'} /></button>
    <button class="icon" onclick={() => (ai.open = false)} aria-label="Close AI panel" data-tip="Close" data-tip-pos="end"><Icon name="close" stroke={2.2} /></button>
  </div>

  {#if !ai.model}
    <div class="setup">
      <div class="hello">
        <span class="mark" aria-hidden="true"><Icon name="sparkles" size={20} stroke={1.7} /></span>
        <h3>Connect an AI model</h3>
        <p>Add a provider and model in settings.</p>
        <button class="pill" onclick={() => openSettings('assistant')}><Icon name="settings" size={13} />Open AI settings</button>
      </div>
    </div>
  {:else if listing && !ai.full}
    <div class="list">{@render conversations()}</div>
  {:else}
    <div class="list" bind:this={list} aria-live="polite">
      {#each chat?.msgs ?? [] as m, i (i)}
        {#if m.role === 'user'}
          <p class="you sel-text">{m.show}</p>
        {:else}
          {@const want = m.exports === undefined && WANTS_FILE.test(chat?.msgs[i - 1]?.show ?? '')}
          <div class="reply">
            {#if m.work}{@render activity(m.work.steps, m.work.ms)}{/if}
            <div>
              {#each parts(m.show) as p, j (j)}
                {@const r = runs[p.text]}
                {#if p.code && want && READS.test(p.text)}
                  {@render fileCard(p.text)}
                {:else if p.code}
                  <div class="code">
                    <div>
                      <span>Query</span>
                      <button class="text" onclick={() => copy(p.text)}><Icon name={copied === p.text ? 'check' : 'copy'} size={12} />{copied === p.text ? 'Copied' : 'Copy'}</button>
                      <button class="text" onclick={() => { ai.full = false; ws.reopen(p.text); }}><Icon name="query" size={12} />Use in editor</button>
                      <button class="text" disabled={runs[p.text]?.busy} onclick={() => exec(p.text)}><Icon name={runs[p.text]?.busy ? 'loader' : 'play'} size={12} />{runs[p.text]?.sure ? 'Run? Click to confirm' : 'Run'}</button>
                    </div>
                    <pre class="mono sel-text">{@html highlight(p.text)}</pre>
                    {#if r?.err}<p class="out err sel-text">{r.err}</p>
                    {:else if r?.page}
                      {@const g = r.page.grid}
                      {#if g.columns.length}
                        <div class="tbl"><div class="out"><table class="mono sel-text">
                          <thead><tr>{#each g.columns as c, k (k)}<th>{c}</th>{/each}</tr></thead>
                          <tbody>{#each g.rows as row, k (k)}<tr>{#each row as v, m (m)}<td class:nul={v === null} title={v ?? undefined}>{v ?? 'NULL'}</td>{/each}</tr>{/each}</tbody>
                        </table></div>
                        {#if r.busy}<div class="veil" aria-label="Loading"><Icon name="loader" size={18} stroke={2.2} class="spin" /></div>{/if}</div>
                        <p class="meta"><span>{r.note ?? `${g.rows.length} row${g.rows.length === 1 ? '' : 's'}${r.page.total ? ` of ${r.page.total}` : ''} · ${r.page.ms} ms`}</span>
                          {#if READS.test(p.text)}<button class="text" title="Export all rows as CSV" aria-label="Export CSV" disabled={r.busy} onclick={() => exportCsv(p.text)}><Icon name="download" size={12} /></button>{/if}
                          {#if READS.test(p.text)}<button class="text" title="Run again" aria-label="Run again" disabled={r.busy} onclick={() => exec(p.text)}><Icon name={r.busy ? 'loader' : 'refresh'} size={12} class={r.busy ? 'spin' : ''} /></button>{/if}
                        </p>
                      {:else}<p class="meta">{g.affected ? `${g.affected} row${g.affected === 1 ? '' : 's'} affected` : 'Done'} · {r.page.ms} ms</p>{/if}
                    {/if}
                  </div>
                {:else if p.ask}
                  <div class="next"><span>Ask next</span>{#each p.ask as q (q)}<button disabled={ai.busy} onclick={() => submit(q)}>{q}<Icon name="send" size={13} /></button>{/each}</div>
                {:else}
                  <div class="md sel-text">{@html format(p.text)}</div>
                {/if}
              {/each}
              {#each m.exports ?? [] as text (text)}{@render fileCard(text)}{/each}
            </div>
          </div>
        {/if}
      {:else}
        <div class="start">
          <span class="mark" aria-hidden="true"><Icon name="sparkles" size={20} stroke={1.7} /></span>
          <h3>Ask about {ws.dbName && !isFile(ws.conn.driver) ? ws.dbName : ws.conn.name}</h3>
          <p>Ask in plain words. It reads your {ws.noun}s and columns, runs read-only queries and answers, and never changes data.</p>
          <span class="about">{ws.conn.kind || ws.conn.driver} · {count} {ws.noun}{count === 1 ? '' : 's'}</span>
          <div class="ideas">
            {#each suggestions as s (s)}<button disabled={ai.busy} onclick={() => submit(s)}>{s}<Icon name="send" size={13} /></button>{/each}
          </div>
          <p class="note">Tip: press <b>+</b> to focus on specific {ws.noun}s, or open <b>Agents</b> for a data quality check.</p>
        </div>
      {/each}
      {#if ai.busy}
        {@render activity(ai.steps)}
      {/if}
      {#if ai.err}<p class="bad sel-text" role="alert">{ai.err}</p>{/if}
      {#if storeError()}<p class="bad" role="alert">{storeError()}</p>{/if}
    </div>
  {/if}

  {#if ai.model && (ai.full || !listing)}
  <div class="foot">
    {#if sql}
      <div class="quick">
        {#if sql}
          {#each [['explain', 'Explain query'], ['optimize', 'Optimize'], ['fix', 'Fix error']] as [a, label] (a)}
            {#if a !== 'fix' || ws.cur?.err}<button class="pill" disabled={ai.busy} onclick={() => { listing = false; send('', a as Action); }}>{label}</button>{/if}
          {/each}
        {/if}
      </div>
    {/if}
    <div class="ask" class:busy={ai.busy}>
      {#if ai.pinned.length}
        <div class="chips">{#each ai.pinned as t (t)}<button class="chip" disabled={ai.busy} onclick={() => togglePin2(t)} aria-label="Remove {t}"><Icon name="table" size={12} />{t}<span aria-hidden="true">×</span></button>{/each}</div>
      {/if}
      <textarea bind:this={box} bind:value={draft} onkeydown={onkey} rows="2" aria-label="Question" placeholder="Ask about this database…"></textarea>
      <div class="bar">
        <button class="tool" disabled={ai.busy} aria-expanded={ctx} aria-label="Add context" data-tip="Add tables as context" data-tip-pos="start" onclick={() => { ctx = !ctx; agents = false; ctxQ = ''; }}><Icon name="plus" size={15} /></button>
        {#if canRun(ws.conn.driver)}<button class="tool" disabled={ai.busy} aria-expanded={agents} aria-label="Agents" data-tip="Agents" data-tip-pos="start" onclick={() => { agents = !agents; ctx = false; }}><Icon name="wand" size={14} /></button>{/if}
        <Picker label="Provider" title="Choose a provider" disabled={ai.busy} value={ai.url} items={ai.servers.map((v) => ({ value: v.url, label: providerName(v.url) }))} onpick={switchProvider} foot={{ label: 'Add provider', run: () => openSettings('assistant') }}>
          {#snippet lead(i)}<ProviderLogo url={i?.value ?? ai.url} size={13} />{/snippet}
        </Picker>
        <Picker label="Model" title="Choose a model" disabled={ai.busy} value={ai.model} items={(models.includes(ai.model) ? models : [ai.model, ...models]).map((m) => ({ value: m, label: m }))} onopen={loadModels} onpick={switchModel} empty="No models found" />
        <!-- While it works, the send button is Stop: it ends the run after the call in progress. -->
        {#if ai.busy}
          <button class="go" disabled={ai.stopping} onclick={stopRun} aria-label={ai.stopping ? 'Stopping' : 'Stop'} data-tip={ai.stopping ? 'Stopping…' : 'Stop'} data-tip-pos="end"><Icon name="stop" size={12} /></button>
        {:else}
          <button class="go" disabled={!draft.trim()} onclick={() => submit()} aria-label="Send"><Icon name="send" stroke={2.4} /></button>
        {/if}
        {#if ctx}
          <div class="pop" role="dialog" aria-label="Add context">
            <div class="ptitle"><b>Add {ws.noun}s as context</b>{#if ai.pinned.length}<button onclick={() => (ai.pinned = [])}>Clear</button>{/if}</div>
            {#if tables.length > 6}<div class="psearch"><Icon name="search" size={13} /><input bind:value={ctxQ} placeholder="Search {ws.noun}s…" aria-label="Search {ws.noun}s" /></div>{/if}
            <div class="plist">
              {#each tables.filter((n) => n.toLowerCase().includes(ctxQ.trim().toLowerCase())) as n (n)}<label><input type="checkbox" checked={ai.pinned.includes(n)} onchange={() => togglePin2(n)} /><Icon name="table" size={13} />{n}</label>{:else}<p>No {ws.noun}s found.</p>{/each}
            </div>
          </div>
        {/if}
        {#if agents}
          <div class="pop agents" role="dialog" aria-label="Agents">
            <div class="ptitle"><b>Agents</b></div>
            {#each AGENTS as g (g.name)}<button onclick={() => { agents = false; g.run(); }}><Icon name="wand" size={14} /><span><b>{g.name}</b><small>{g.note}</small></span></button>{/each}
          </div>
        {/if}
      </div>
    </div>
    <p class="cloud ellipsis">{local ? 'Runs on this computer' : `Sends schema${ai.rows ? ', query and result rows' : ' and query'} to ${ai.url.replace(/^\w+:\/\/([^/]+).*/, '$1')}`}</p>
  </div>
  {/if}
  </div>
</aside>

{#if deleting}
  {@const c = deleting}
  <Modal quiet danger width={380} submit="Delete chat" run={async () => deleteChat(c.id)} onclose={() => (deleting = null)}>
    {#snippet title()}Delete chat?{/snippet}
    <p>“{c.title}” and all its messages will be permanently removed from this computer. Your database and saved queries aren't affected.</p>
  </Modal>
{/if}

<style>
  .panel {
    flex: 0 0 380px; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden;
    border: 1px solid var(--border); border-radius: 18px; background: var(--surface); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
  }
  /* Full screen: the whole workspace, with the conversation kept to a readable column. */
  .panel.full { flex: 1 1 0 !important; flex-direction: row; }
  .main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .side { flex: 0 0 260px; min-width: 260px; min-height: 0; display: flex; flex-direction: column; border-right: 1px solid var(--border-soft); background: var(--sunken); }
  .side > div { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 8px 12px; }
  .new { display: flex; align-items: center; justify-content: center; gap: 7px; height: 32px; margin: 8px 8px 4px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 12.5px; cursor: pointer; }
  .new:hover:not(:disabled) { border-color: var(--text-3); }
  .new:disabled { opacity: 0.5; cursor: default; }
  .full .list, .full .foot { padding-inline: max(24px, calc((100% - 1040px) / 2)); }
  .head { flex: none; display: flex; align-items: center; gap: 4px; height: 44px; padding: 0 8px; border-bottom: 1px solid var(--border-soft); font-size: 13px; }
  .head b { flex: 1; min-width: 0; padding: 0 4px; }
  .text { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px; border: 0; border-radius: 999px; background: none; color: var(--text-3); font: inherit; cursor: pointer; }
  .text:hover:not(:disabled) { background: var(--hover); color: var(--text); }
  .icon { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: none; color: var(--text-2); cursor: pointer; }
  .icon:hover:not(:disabled), .icon.on { background: var(--hover); color: var(--text); }
  .icon:disabled { opacity: 0.4; cursor: default; }
  .pill { min-height: 28px; padding: 4px 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; cursor: pointer; }
  .pill:hover:not(:disabled) { border-color: var(--text-3); }
  .pill:disabled { opacity: 0.5; cursor: default; }

  .setup { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 22px; padding: 18px 14px; }
  .full .setup { padding-inline: max(24px, calc((100% - 440px) / 2)); }
  .hello { display: flex; flex-direction: column; align-items: center; margin: 8px 0 2px; text-align: center; }
  .hello h3 { margin: 12px 0 0; font-size: 15px; letter-spacing: -0.01em; }
  .hello p { margin-top: 4px; color: var(--text-3); }
  .list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 6px 12px 12px; font-size: 14px; line-height: 1.55; }
  .list p { margin: 8px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .md { line-height: 1.65; overflow-wrap: anywhere; }
  .md :global(:is(p, ul, ol, table)) { margin: 0 0 12px; }
  .md :global(:last-child) { margin-bottom: 0; }
  .md :global(h4) { margin: 18px 0 8px; font-size: 14.5px; font-weight: 650; letter-spacing: -0.01em; }
  .md :global(h4:first-child) { margin-top: 0; }
  .md :global(:is(ul, ol)) { padding-left: 18px; }
  .md :global(li) { margin-bottom: 10px; padding-left: 2px; }
  .md :global(li.sub) { margin: -4px 0 6px 16px; }
  .md :global(li::marker) { color: var(--text-3); }
  .md :global(b) { font-weight: 650; }
  .md :global(b.label) { display: block; }
  /* A titled item is its own small section: the title does the bullet's job. */
  .md :global(li:has(> b.label)) { margin-left: -18px; padding-left: 0; list-style: none; }
  /* Names read as code without a box each: a list of twenty stays calm. */
  .md :global(code) { font: 13px "SF Mono", ui-monospace, Menlo, monospace; color: var(--kw); }
  .md :global(table) { display: table; width: 100%; border-collapse: collapse; font-size: 13.5px; }
  .md :global(:is(th, td)) { padding: 5px 10px; border: 1px solid var(--border); text-align: left; vertical-align: top; }
  .md :global(th) { background: var(--sunken); font-weight: 600; }
  .list p.you { width: fit-content; max-width: 85%; margin: 16px 0 14px auto; padding: 8px 13px; border-radius: 16px 16px 4px 16px; background: var(--hover); }
  .reply { min-width: 0; margin: 12px 0; }
  .work { margin-bottom: 10px; color: var(--text-3); font-size: 12.5px; }
  .work summary, .work li > div { display: flex; align-items: center; gap: 8px; min-height: 24px; list-style: none; }
  .work summary { cursor: pointer; }
  .work summary::-webkit-details-marker { display: none; }
  .work summary:hover { color: var(--text-2); }
  .work ul { margin: 2px 0 0 5px; padding: 0 0 0 14px; list-style: none; border-left: 1px solid var(--border); }
  .work li :global(svg) { flex: none; }
  .turn { display: flex; transform: rotate(-90deg); transition: transform 0.15s; }
  details[open] > summary > .turn { transform: none; }
  .list .work p { margin: 0 0 4px 20px; font-size: 11.5px; }
  /* The running step shimmers. */
  .work .running span {
    background: linear-gradient(90deg, var(--text-3) 35%, var(--text) 50%, var(--text-3) 65%) 0 0 / 250% 100%;
    -webkit-background-clip: text; background-clip: text; color: transparent; animation: shimmer 1.6s linear infinite;
  }
  @keyframes shimmer { from { background-position: 100% 0; } to { background-position: -50% 0; } }
  @media (prefers-reduced-motion: reduce) { .work .running span { animation: none; color: var(--text-2); } .turn { transition: none; } }
  .reply > div > :last-child { margin-bottom: 0; }
  .reply > div > .md { margin-bottom: 8px; }
  .list p.bad { color: var(--danger); }
  .empty { color: var(--text-3); text-align: center; padding: 40px 12px; }
  .start { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100%; padding: 12px 8px; text-align: center; }
  .mark { display: grid; place-items: center; width: 42px; height: 42px; border: 1px solid var(--border); border-radius: 13px; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05); }
  .start h3 { margin: 14px 0 0; color: var(--text); font-size: 15px; letter-spacing: -0.01em; text-transform: none; }
  .list .start p { max-width: 340px; margin: 4px 0 18px; color: var(--text-3); font-size: 12.5px; }
  .about { margin: -6px 0 16px; padding: 3px 10px; border-radius: 999px; background: var(--sunken); color: var(--text-2); font-size: 11.5px; }
  .list .start p.note { max-width: 300px; margin: 14px 0 0; font-size: 11.5px; }
  .ideas { width: 100%; max-width: 320px; border: 1px solid var(--border); border-radius: 14px; overflow: hidden; }
  .ideas button { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; padding: 10px 12px; border: 0; background: none; color: var(--text-2); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
  .ideas button + button { border-top: 1px solid var(--border-soft); }
  .ideas button:hover:not(:disabled) { background: var(--row-hover); color: var(--text); }
  .next { display: flex; flex-direction: column; margin-top: 12px; border: 1px solid var(--border); border-radius: 14px; overflow: hidden; }
  .next span { padding: 8px 12px 6px; color: var(--text-3); font-size: 11.5px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
  .next button { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 12px; border: 0; border-top: 1px solid var(--border-soft); background: none; color: var(--text-2); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  .next button:hover:not(:disabled) { background: var(--row-hover); color: var(--text); }
  .next :global(svg) { flex: none; color: var(--text-3); transform: rotate(45deg); }
  .ideas :global(svg) { flex: none; color: var(--text-3); transform: rotate(45deg); }

  .code { margin: 12px 0; border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
  .code pre { margin: 0; padding: 11px 12px; overflow-x: auto; font-size: 13px; line-height: 1.7; }
  .code pre :global(.kw) { color: var(--kw); }
  .code pre :global(.fn) { color: var(--fn); }
  .code pre :global(.str) { color: var(--str); }
  .code pre :global(.num) { color: var(--accent); }
  .code pre :global(.com) { color: var(--text-3); font-style: italic; }
  .code > div:first-child { display: flex; align-items: center; gap: 2px; padding: 2px 4px 2px 12px; border-bottom: 1px solid var(--border-soft); background: var(--sunken); }
  .tbl { position: relative; }
  .veil { position: absolute; inset: 0; z-index: 2; display: grid; place-items: center; color: var(--text-2); background: color-mix(in srgb, var(--surface) 70%, transparent); backdrop-filter: blur(1px); }
  .out { max-height: 240px; overflow: auto; border-top: 1px solid var(--border-soft); background: var(--surface); }
  .out table { border-collapse: separate; border-spacing: 0; min-width: 100%; font-size: 13px; }
  .out th, .out td { padding: 0 12px; height: 26px; line-height: 16px; text-align: left; white-space: nowrap; border-bottom: 1px solid var(--border-soft); border-right: 1px solid var(--border-soft); }
  .out th:last-child, .out td:last-child { border-right: 0; }
  .out th { position: sticky; top: 0; z-index: 1; font-weight: 600; color: var(--text-2); background: color-mix(in srgb, var(--sunken) 55%, var(--surface)); border-bottom-color: var(--border); }
  .out td { max-width: 260px; overflow: hidden; text-overflow: ellipsis; }
  .out tbody tr:nth-child(even) td { background: var(--row-alt); }
  .out tbody tr:hover td { background: color-mix(in srgb, var(--accent) 8%, var(--surface)); }
  .out td.nul { color: var(--text-3); font-style: italic; }
  p.out.err { margin: 0; padding: 8px 12px; color: var(--danger, #d33); font-size: 12px; white-space: pre-wrap; }
  .file { display: flex; align-items: center; gap: 10px; margin: 12px 0 4px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 12px; background: var(--sunken); }
  .file > span { flex: 1; min-width: 0; font-size: 12px; }
  .file small { display: block; color: var(--text-3); font-size: 11px; }
  .sqlview { margin-bottom: 12px; font-size: 11px; color: var(--text-3); }
  .sqlview summary { cursor: pointer; }
  .sqlview pre { margin: 6px 0 0; padding: 8px 10px; overflow-x: auto; font-size: 13px; line-height: 1.6; border: 1px solid var(--border-soft); border-radius: 10px; color: var(--text); }
  .code .meta { display: flex; align-items: center; justify-content: space-between; }
  .code .meta span { flex: 1; }
  .code .meta { margin: 0; padding: 4px 12px; color: var(--text-3); font-size: 11px; }
  .code > div:first-child span { flex: 1; color: var(--text-3); font-size: 11px; font-weight: 600; }

  .group { margin-top: 12px; }
  .group summary { display: flex; align-items: center; gap: 4px; height: 28px; padding: 0 10px; color: var(--text-3); font-size: 12.5px; list-style: none; cursor: pointer; }
  .group summary::-webkit-details-marker { display: none; }
  .group summary .turn { opacity: 0; }
  .group summary:hover .turn, .group summary:focus-visible .turn, .group:not([open]) .turn { opacity: 1; }
  .row { display: flex; align-items: center; margin-bottom: 1px; padding-right: 4px; border-radius: 10px; }
  .row:hover { background: var(--row-hover); }
  .row.on { background: var(--hover); }
  .item { flex: 1; min-width: 0; height: 36px; padding: 0 10px; border: 0; background: none; color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  /* No room taken until wanted, so titles get the whole row. focus-within: still reachable by keyboard. */
  .row:not(:hover, :focus-within) .act, .act:disabled { display: none; }
  .foot { flex: none; padding: 6px 12px 8px; }
  .ask { position: relative; display: flex; flex-direction: column; gap: 2px; padding: 10px 8px 8px 14px; border: 1px solid var(--border); border-radius: 18px; background: var(--surface); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 10px 28px -14px rgba(0, 0, 0, 0.28); transition: border-color 0.15s, box-shadow 0.15s; }
  .ask:focus-within { border-color: var(--text-3); box-shadow: 0 0 0 3px color-mix(in srgb, var(--focus) 40%, transparent), 0 10px 28px -14px rgba(0, 0, 0, 0.28); }
  .ask textarea { display: block; width: 100%; min-height: 48px; padding: 0; border: 0; outline: none; resize: none; background: none; color: var(--text); font: inherit; font-size: 14px; line-height: 24px; }
  .ask textarea::placeholder { color: var(--text-3); }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; padding-bottom: 6px; }
  .chip { display: inline-flex; align-items: center; gap: 5px; min-height: 22px; padding: 0 8px; border: 0; border-radius: 999px; background: var(--accent-soft); color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
  .chip:hover { background: var(--hover); }
  .chip span { color: var(--text-3); font-size: 14px; line-height: 1; }
  .bar { display: flex; align-items: center; gap: 2px; margin-left: -6px; }
  .bar .go { margin-left: auto; }
  .tool { display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 50%; background: none; color: var(--text-3); cursor: pointer; }
  .tool:hover:not(:disabled), .tool[aria-expanded='true'] { background: var(--hover); color: var(--text); }
  .tool:disabled { opacity: 0.4; cursor: default; }
  .pop { position: absolute; left: 0; width: min(340px, 100%); bottom: calc(100% + 8px); z-index: 20; padding: 6px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); box-shadow: var(--shadow); }
  .ptitle { display: flex; align-items: center; justify-content: space-between; padding: 4px 8px 6px; }
  .ptitle b { font-size: 12px; font-weight: 600; color: var(--text-2); }
  .ptitle button { border: 0; background: none; color: var(--text-3); font: inherit; font-size: 12px; cursor: pointer; }
  .ptitle button:hover { color: var(--text); }
  .psearch { display: flex; align-items: center; gap: 6px; margin: 0 2px 4px; padding: 6px 8px; border-radius: 8px; background: var(--accent-soft); color: var(--text-3); }
  .psearch input { flex: 1; min-width: 0; border: 0; outline: none; background: none; color: var(--text); font: inherit; font-size: 12.5px; }
  .plist { max-height: clamp(56px, calc(100vh - 290px), 200px); overflow-y: auto; }
  .pop label { display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-radius: 8px; cursor: pointer; }
  .pop label:hover { background: var(--hover); }
  .pop p { margin: 6px; color: var(--text-3); }
  .pop.agents button { display: flex; gap: 10px; width: 100%; padding: 8px; border: 0; border-radius: 8px; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
  .pop.agents button:hover { background: var(--hover); }
  .pop.agents span { display: flex; flex-direction: column; gap: 2px; }
  .pop.agents b { font-weight: 500; }
  .pop.agents small { color: var(--text-3); font-size: 11.5px; line-height: 1.35; }
  .go { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent); cursor: pointer; }
  .go:disabled { opacity: 0.35; cursor: default; }
  .cloud { margin: 6px 4px 0; color: var(--text-3); font-size: 11px; text-align: center; }
</style>
